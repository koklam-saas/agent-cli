// 商户 CLI 只负责登录、安装引导 Skill 和转发云端 Agent 协议。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError } from '../api.mjs';
import { agentLogin, agentLogout, agentStatus, PROBE_PATH } from './agent-auth.mjs';
import { assertAgentApiBase, createAgentClient, loadAgentSession } from './agent-session.mjs';
import { installSkillFiles } from './resources.mjs';
import { agentUpgradeCheck } from './upgrade.mjs';

export const AGENT_ENTRY_COMMANDS = new Set(['agent', 'commands', 'tool', 'skill']);

const EXIT_CODES = {
  NOT_LOGGED_IN: 3,
  AUTH_REQUIRED: 3,
  FORBIDDEN: 4,
  QR_EXPIRED: 4,
  QR_REJECTED: 4,
  UPSTREAM_REJECTED: 4,
  UPSTREAM_UNAVAILABLE: 5,
  INVALID_ARGUMENT: 2,
  INVALID_RESPONSE: 5,
  NETWORK_ERROR: 5,
};

function invalidArg(message) {
  throw new ApiError(message, 'INVALID_ARGUMENT');
}

function toAgentError(err) {
  if (err instanceof ApiError) {
    if (Object.hasOwn(EXIT_CODES, err.code)) return { code: err.code, message: err.message };
    if (err.code === 401) return { code: 'AUTH_REQUIRED', message: '会话未授权或已过期，请重新执行 koklam agent login --grant <id>' };
    if (err.code === 403) return { code: 'FORBIDDEN', message: err.message };
    if (err.code === 'NETWORK' || err.code === 'TIMEOUT') return { code: 'NETWORK_ERROR', message: err.message };
    if (err.code === 429 || err.code >= 500) return { code: 'UPSTREAM_UNAVAILABLE', message: err.message };
    if (err.code >= 200 && err.code < 300) return { code: 'INVALID_RESPONSE', message: '云端返回了非 JSON 响应' };
    if (typeof err.code === 'number') return { code: 'UPSTREAM_REJECTED', message: err.message };
  }
  return { code: 'INVALID_RESPONSE', message: err?.message ?? String(err) };
}

function parseAgentArgs(argv, { valueFlags = [], switches = [], positional = 0 } = {}) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (Object.hasOwn(flags, key)) invalidArg(`参数重复：${arg}`);
      if (arg === '--json' || switches.includes(arg)) {
        flags[key] = true;
      } else if (valueFlags.includes(arg)) {
        const value = argv[++i];
        if (!value || value.startsWith('--')) invalidArg(`${arg} 需要一个值`);
        flags[key] = value;
      } else {
        invalidArg(`无法识别的参数：${arg}`);
      }
    } else {
      if (rest.length === positional) invalidArg('多余的位置参数');
      rest.push(arg);
    }
  }
  return { flags, rest };
}

/** 只查询并提示，不下载、不替换任何文件。 */
async function runUpgradeCheck(rest, { emit, deps }) {
  const { flags } = parseAgentArgs(rest, { switches: ['--check'] });
  if (!flags.check) invalidArg('用法：koklam agent upgrade --check（只检查并提示，不下载、不自动替换）');
  const result = await agentUpgradeCheck({ fetchImpl: deps.fetchImpl, env: deps.env });
  if (flags.json) {
    emit(true, result);
    return 0;
  }
  deps.stdout(`当前版本 ${result.current}，npm 最新版本 ${result.latest}`);
  if (result.update_available === true) {
    deps.stdout(`有新版本：执行 npm install -g ${result.package}@${result.latest} 更新，然后重新执行 koklam skill install。本命令只提示，不会自动替换`);
  } else if (result.update_available === false) {
    deps.stdout('已是最新，无需更新');
  } else {
    deps.stdout(`无法比较版本号，请到 ${result.registry} 查看`);
  }
  return 0;
}

async function runAgent(sub, rest, ctx) {
  if (sub === 'upgrade') return runUpgradeCheck(rest, ctx);
  const { emit, deps } = ctx;
  const io = { fetchImpl: deps.fetchImpl, now: deps.now, sleepFn: deps.sleep, renderQr: deps.renderQr, stderr: deps.stderr, env: deps.env, version: deps.version };
  if (sub === 'login') {
    const { flags } = parseAgentArgs(rest, { switches: ['--begin', '--complete'], valueFlags: ['--grant'] });
    if (flags.begin && flags.complete) invalidArg('koklam agent login 的 --begin 与 --complete 不能同时使用');
    if (flags.complete && flags.grant !== undefined) invalidArg('--grant 只能在发起登录时指定，不能与 --complete 同用');
    const { qr, result } = await agentLogin({
      ...io,
      mode: flags.begin ? 'begin' : flags.complete ? 'complete' : 'blocking',
      agentGrantId: flags.grant,
    });
    // stdout 只输出 JSON：二维码信息一行，登录结果一行（--begin 只有前者，--complete 只有后者）。
    if (qr) emit(flags.json, qr);
    if (result) emit(flags.json, result);
    return 0;
  }
  if (sub === 'status') {
    const { flags } = parseAgentArgs(rest);
    emit(flags.json, await agentStatus(io));
    return 0;
  }
  if (sub === 'logout') {
    const { flags } = parseAgentArgs(rest);
    const result = await agentLogout(io);
    if (!flags.json) deps.stderr('✓ 已退出登录');
    emit(flags.json, result);
    return 0;
  }
  invalidArg(`未知子命令：koklam agent ${sub ?? ''}（可用：login / status / logout / upgrade）`);
}

/** 安装会清空 <dir>/koklam/，所以只接受绝对路径（允许前导 ~）。 */
function resolveSkillDir(raw) {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
  if (!path.isAbsolute(raw)) invalidArg('koklam skill install 的 --dir 须为绝对路径（支持前导 ~），未创建或删除任何文件');
  return raw;
}

/** 只有声明 name: koklam 的 Skill 目录才允许清空覆盖。 */
function isKoklamSkillDir(dir) {
  let content;
  try {
    content = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
  } catch {
    return false;
  }
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return frontmatter !== null && /^name:\s*koklam\s*$/m.test(frontmatter[1]);
}

function runSkillInstall(rest, { emit, deps }) {
  const { flags } = parseAgentArgs(rest, { valueFlags: ['--dir'] });
  const targetRoot = flags.dir === undefined ? path.join(os.homedir(), '.agents', 'skills') : resolveSkillDir(flags.dir);
  const target = path.join(targetRoot, 'koklam');
  // 只覆盖 koklam 自己的 Skill，同时清理旧版业务参考文件。
  if (fs.existsSync(target)) {
    if (!isKoklamSkillDir(target)) invalidArg(`目标目录不是 koklam Skill，拒绝覆盖：${target}`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  installSkillFiles(target);
  if (!flags.json) deps.stderr(`✓ Skill 已安装到 ${target}`);
  emit(flags.json, { installed: true, dir: targetRoot, path: target });
  return 0;
}

function parseToolCall(argv) {
  const { flags, rest: [name] } = parseAgentArgs(argv, { valueFlags: ['--args'], positional: 1 });
  // 只校验 MCP 工具名语法。名称是否存在、是否获权均由服务端决定。
  if (!name || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) invalidArg('需要合法的工具名（见 koklam commands --json）');
  let args;
  let unsafeNumber = false;
  try {
    args = JSON.parse(flags.args, (_key, value) => {
      if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
        unsafeNumber = true;
      }
      return value;
    });
  } catch {
    invalidArg('--args 需要一个 JSON 对象');
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) invalidArg('--args 需要一个 JSON 对象');
  if (unsafeNumber) invalidArg('--args 不支持超出安全整数范围的整数或非有限数值；请将 ID 写成十进制字符串');
  return { flags, body: { name, arguments: args } };
}

/** 成功返回 0；--json 输出 {ok:true,data} 或 {ok:false,error:{code,message,detail?}}。 */
export async function runAgentCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((line) => console.log(line));
  const stderr = deps.stderr ?? ((line) => console.error(line));
  const [cmd, sub, ...rest] = argv;
  const isConfirmationStatus = cmd === 'tool' && sub === 'status';
  let accessToken;
  const redact = (line, token) => token === undefined ? line : line.replaceAll(token, '[已隐藏]');
  const printJson = (value, space) => stdout(redact(JSON.stringify(value, null, space), accessToken && JSON.stringify(accessToken).slice(1, -1)));
  const emit = (json, data) => printJson(json ? { ok: true, data } : data, json ? undefined : 2);
  const emitError = (error) => {
    if (argv.includes('--json')) printJson({ ok: false, error });
    stderr(`✗ ${redact(error.message, accessToken)}`);
    return Object.hasOwn(EXIT_CODES, error.code) ? EXIT_CODES[error.code] : 4;
  };
  const ctx = { emit, deps: { ...deps, stdout, stderr } };
  try {
    if (cmd === 'agent') return await runAgent(sub, rest, ctx);
    if (cmd === 'skill' && sub === 'install') return runSkillInstall(rest, ctx);

    let endpoint;
    let parsed;
    if (cmd === 'commands') {
      parsed = parseAgentArgs(argv.slice(1));
      endpoint = PROBE_PATH;
    } else if (cmd === 'skill' && sub === 'list') {
      parsed = parseAgentArgs(rest);
      endpoint = '/ai/agent/skills';
    } else if (cmd === 'tool' && sub === 'call') {
      parsed = parseToolCall(rest);
      endpoint = '/ai/agent/tools/call';
    } else if (isConfirmationStatus) {
      parsed = parseAgentArgs(rest, { positional: 1 });
      const [id] = parsed.rest;
      if (!id || !/^[1-9][0-9]{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) {
        invalidArg('confirmationId 必须是不带符号的十进制正整数 ID（Long 范围内）');
      }
      endpoint = `/ai/agent/confirmations/${id}`;
    } else {
      invalidArg('未知商户命令；可用：agent、commands、tool call、tool status、skill list、skill install');
    }

    const session = loadAgentSession();
    accessToken = session.accessToken;
    await assertAgentApiBase(session.apiBaseUrl);
    const client = createAgentClient(session, deps);
    const response = parsed.body === undefined ? await client.get(endpoint) : await client.post(endpoint, parsed.body);
    const payload = response?.data;
    if (response?.code !== 200) throw new ApiError('云端 Agent 响应缺少有效的 R 信封', 'INVALID_RESPONSE');
    if (isConfirmationStatus) {
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new ApiError('云端确认状态响应不是对象', 'INVALID_RESPONSE');
      }
      emit(parsed.flags.json, payload);
    } else if (parsed.body === undefined) {
      if (!Array.isArray(payload)) throw new ApiError('云端 Agent 目录响应不是数组', 'INVALID_RESPONSE');
      emit(parsed.flags.json, payload);
    } else if (payload?.ok === true && Object.hasOwn(payload, 'data')) {
      emit(parsed.flags.json, payload.data);
    } else if (payload?.ok === false && typeof payload.error?.code === 'string' && payload.error.code && typeof payload.error.message === 'string') {
      const { code, message, detail } = payload.error;
      return emitError(detail === undefined ? { code, message } : { code, message, detail });
    } else {
      throw new ApiError('云端工具响应缺少有效的结果或错误', 'INVALID_RESPONSE');
    }
    return 0;
  } catch (err) {
    return emitError(toAgentError(err));
  }
}
