// 商户 Agent 会话：~/.koklam/agent/session.json（0600）读写、agent 请求头与云端地址解析。
// 与运维 CLI 的 ~/.koklam/session.json 完全隔离：agent 命令不读运维会话，运维命令也不读 agent 会话。
// 会话文件只保存短时 access token，不保存 refresh token（账号态换票一次性，过期重新扫码）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pkg from '../../package.json' with { type: 'json' };
import { ApiError, assertPublicApiBase, createClient } from '../api.mjs';
import { resolveKoklamDir } from '../paths.mjs';

/** agent 客户端：sys_client 中 device_type=agent、grant_type=agent_qr 的那一行；随包发布后不可更改。 */
export const AGENT_CLIENT_ID = '5f8abc47dc646183159ce26276d86bd0';
/** content-language 默认值；随 Agent 所在系统语言（LC_ALL/LANG/LANGUAGE）变化。 */
export const DEFAULT_LANGUAGE = 'zh-CN';
/** package.json 版本即 CLI 版本（06_cli_skill.md §5.5）。 */
export const CLI_VERSION = pkg.version;

/** agent 命令只读这个环境变量；不内置 beta IP，正式域名未定前由调用方显式配置。 */
export const API_BASE_URL_ENV = 'KOKLAM_API_BASE_URL';

export function resolveAgentDir() {
  return path.join(resolveKoklamDir(), 'agent');
}

export function resolveAgentSessionFile() {
  return path.join(resolveAgentDir(), 'session.json');
}

/** --begin 与 --complete 之间暂存挑战参数；120 秒后由 --complete 判定过期并清理。 */
export function resolveAgentPendingFile() {
  return path.join(resolveAgentDir(), 'pending-login.json');
}

/** 读取 agent 会话；缺失、损坏、客户端不匹配都按未登录处理，不尝试修复。 */
export function loadAgentSession() {
  const file = resolveAgentSessionFile();
  if (!fs.existsSync(file)) {
    throw new ApiError('还没有登录会话，请先执行 koklam agent login --grant <id>', 'NOT_LOGGED_IN');
  }
  let session;
  try {
    session = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ApiError(`会话文件损坏，请重新执行 koklam agent login --grant <id>（${file}）`, 'NOT_LOGGED_IN');
  }
  const required = ['apiBaseUrl', 'clientId', 'tenantId', 'account', 'accessToken', 'savedAt', 'cliVersion', 'expiresAt'];
  if (!session || typeof session !== 'object' || required.some((key) => typeof session[key] !== 'string' || !session[key])) {
    throw new ApiError('会话文件不完整，请重新执行 koklam agent login --grant <id>', 'NOT_LOGGED_IN');
  }
  if (session.clientId !== AGENT_CLIENT_ID) {
    throw new ApiError('会话不属于 koklam agent 客户端，请重新执行 koklam agent login --grant <id>', 'NOT_LOGGED_IN');
  }
  const apiBaseUrl = parseHttpsOrigin(session.apiBaseUrl);
  if (!apiBaseUrl) {
    throw new ApiError(`会话未使用有效的 HTTPS 云端地址，请配置 ${API_BASE_URL_ENV} 后重新执行 koklam agent login --grant <id>`, 'NOT_LOGGED_IN');
  }
  session.apiBaseUrl = apiBaseUrl;
  return session;
}

/** 目录 0700、文件 0600：token 只允许当前用户读取。 */
function writePrivateJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function saveAgentSession(session) {
  writePrivateJson(resolveAgentSessionFile(), session);
}

export function clearAgentSession() {
  fs.rmSync(resolveAgentSessionFile(), { force: true });
}

export function savePendingLogin(pending) {
  writePrivateJson(resolveAgentPendingFile(), pending);
}

export function loadPendingLogin() {
  const file = resolveAgentPendingFile();
  if (!fs.existsSync(file)) {
    throw new ApiError('没有待完成的登录，请先执行 koklam agent login --begin --grant <id>', 'INVALID_ARGUMENT');
  }
  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ApiError(`待完成登录文件损坏，请重新执行 koklam agent login --begin --grant <id>（${file}）`, 'INVALID_ARGUMENT');
  }
  const required = ['apiBaseUrl', 'qrToken', 'browserNonce', 'expiresAt'];
  if (!pending || typeof pending !== 'object' || required.some((key) => pending[key] === undefined || pending[key] === null)) {
    throw new ApiError('待完成登录文件不完整，请重新执行 koklam agent login --begin --grant <id>', 'INVALID_ARGUMENT');
  }
  const apiBaseUrl = parseHttpsOrigin(pending.apiBaseUrl);
  if (!apiBaseUrl) {
    throw new ApiError(`待完成登录未使用有效的 HTTPS 云端地址，请配置 ${API_BASE_URL_ENV} 后重新执行 koklam agent login --begin --grant <id>`, 'INVALID_ARGUMENT');
  }
  pending.apiBaseUrl = apiBaseUrl;
  return pending;
}

export function clearPendingLogin() {
  fs.rmSync(resolveAgentPendingFile(), { force: true });
}

/** 新登录与磁盘缓存共用同一地址约束，不回显可能含凭据的原值。 */
function parseHttpsOrigin(raw) {
  if (typeof raw !== 'string') return undefined;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash) return undefined;
  return parsed.origin;
}

/** 云端地址只认 KOKLAM_API_BASE_URL；未设置直接报错并说明配置方法，不回退到任何内置地址。 */
export function resolveAgentApiBaseUrl(env = process.env) {
  const raw = env[API_BASE_URL_ENV]?.trim();
  if (!raw) {
    throw new ApiError(
      `未设置 ${API_BASE_URL_ENV}：agent 命令不内置云端地址，请先执行 export ${API_BASE_URL_ENV}=<云端地址>（例如 https://api.example.com）再重试`,
      'INVALID_ARGUMENT',
    );
  }
  const apiBaseUrl = parseHttpsOrigin(raw);
  if (!apiBaseUrl) {
    throw new ApiError(`${API_BASE_URL_ENV} 只接受 HTTPS 云端地址（如 https://api.example.com），不能带账号密码、路径、查询串或 hash`, 'INVALID_ARGUMENT');
  }
  return apiBaseUrl;
}

/** SSRF 校验复用 lib/api.mjs；它抛的是普通 Error，这里转成稳定错误码供 agent 消费。 */
export async function assertAgentApiBase(apiBaseUrl) {
  try {
    await assertPublicApiBase(apiBaseUrl);
  } catch (err) {
    throw new ApiError(err.message, 'INVALID_ARGUMENT');
  }
}

/** User-Agent: koklam-cli/<版本> (<os>; <arch>)。 */
export function buildUserAgent(version = CLI_VERSION) {
  return `koklam-cli/${version} (${os.platform()}; ${os.arch()})`;
}

/** 从系统 locale 推导 content-language（zh_CN.UTF-8 → zh-CN）；无法识别时用默认 zh-CN。 */
export function resolveLanguage(env = process.env) {
  const raw = env.LC_ALL || env.LANG || env.LANGUAGE;
  const match = raw ? /^([a-z]{2,3})(?:[_-]([A-Za-z]{2}))?/.exec(raw) : null;
  if (!match) return DEFAULT_LANGUAGE;
  return match[2] ? `${match[1]}-${match[2].toUpperCase()}` : match[1];
}

/**
 * agent 客户端：复用 lib/api.mjs 的 createClient（HTTP、超时、R 解包、SSRF 之外的全部行为），
 * 只追加 content-language 与 User-Agent。Clientid 由基座从 session.clientId 发出（与 Authorization 同源），
 * 这里不能再加一个大小写不同的 clientId 键：undici 会把两个同名头合并成 "X, X"，云端精确比对后直接 401。
 */
export function createAgentClient(session, { fetchImpl, language, version } = {}) {
  const client = createClient(session, { fetchImpl });
  const headers = {
    'content-language': language ?? resolveLanguage(),
    'User-Agent': buildUserAgent(version),
  };
  return {
    get: (urlPath, query) => client.request('GET', urlPath, { query, headers }),
    post: (urlPath, body) => client.request('POST', urlPath, { body, headers }),
  };
}
