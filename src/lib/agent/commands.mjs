// 商户 Agent 封闭命令注册表与执行。注册表是唯一事实源：koklam commands 原样输出，
// 不在清单内的命令直接拒绝，不拼接路由；参数键名与输出字段白名单逐条对照小柯 *Command。
// 输出信封与退出码：--json 为 {ok:true,data} / {ok:false,error:{code,message,detail?}}；
// 0 成功 / 2 参数 / 3 认证 / 4 业务拒绝 / 5 网络、服务不可用或协议错误。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError } from '../api.mjs';
import { parseSemArgs } from '../args.mjs';
import { agentLogin, agentLogout, agentStatus } from './agent-auth.mjs';
import { CLI_VERSION, assertAgentApiBase, createAgentClient, loadAgentSession } from './agent-session.mjs';
import { installSkillFiles } from './resources.mjs';
import { agentUpgradeCheck } from './upgrade.mjs';
import { resolveStoreArg } from './store-resolver.mjs';
import { WHITELISTS, projectResult } from './whitelists.mjs';

/** 分页默认 20、上限 50（与小柯工具一致）；CLI 不暴露 page-size，固定用默认值。 */
export const PAGINATION = { defaultPageSize: 20, maxPageSize: 50 };

const ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LONG_MAX = 9223372036854775807n;

const STORE_ARG = (required) => ({
  name: 'store', flag: '--store', type: 'store', required, maxLength: 100,
  description: '门店 ID 或名称；名称精确命中优先、模糊唯一可用，多命中报 STORE_AMBIGUOUS 并返回候选',
});
const DATE_ARG = {
  name: 'date', flag: '--date', type: 'date', required: false,
  description: '统计日期 yyyy-MM-dd；省略时由服务端按其时区取今天',
};

/**
 * 封闭命令注册表。每条含 name / summary / args / endpoint / permissionHint / xiaokeCommand / whitelistRef；
 * args 每项含 name（参数名，endpoint 引用它）/ flag / type / required / 取值范围。
 * endpoint.query 为「查询参数名 → 参数名」，键名以同名小柯 *Command 为准，不自行发明。
 */
export const COMMANDS = [
  {
    name: 'store search',
    summary: '按门店名关键词查询授权范围内的门店候选，用于把门店名解析成 storeId',
    args: [{ name: 'keyword', flag: '--keyword', type: 'text', required: true, maxLength: 100, description: '门店名关键词（模糊匹配）' }],
    endpoint: { method: 'GET', path: '/system/store/options', query: { keyword: 'keyword' }, pagination: true },
    permissionHint: 'system:store:list',
    xiaokeCommand: 'xiaoke.store.options',
    whitelistRef: 'storeOptions',
  },
  {
    name: 'stats daily',
    summary: '指定日期（默认今天）的营业概览：营业额、订单数、客单价、退款额（云端归档口径）',
    args: [DATE_ARG],
    endpoint: { method: 'GET', path: '/order/stats/daily-summary', query: { date: 'date' } },
    permissionHint: '登录即可',
    xiaokeCommand: 'xiaoke.stats.daily_summary',
    whitelistRef: 'dailySummary',
  },
  {
    name: 'stats trend',
    summary: '近 N 日（默认 7，1–31，含今天）每日营业额与订单数，按店逐条；省略 --store 返回授权范围全部门店',
    args: [
      { name: 'days', flag: '--days', type: 'int', required: false, min: 1, max: 31, defaultValue: 7, description: '统计天数 1-31，默认 7' },
      STORE_ARG(false),
    ],
    endpoint: { method: 'GET', path: '/order/stats/recent-trend', query: { days: 'days', storeId: 'store' } },
    permissionHint: '登录即可',
    xiaokeCommand: 'xiaoke.stats.recent_trend',
    whitelistRef: 'recentTrend',
  },
  {
    name: 'payment daily',
    summary: '指定门店指定日期的收款概览：实收抵扣额、现金、挂账、均额等（不含找零、不扣退款，不代表渠道到账）',
    args: [STORE_ARG(true), DATE_ARG],
    endpoint: { method: 'GET', path: '/system/payment/stats/overview', query: { storeId: 'store', date: 'date' } },
    permissionHint: 'payment:stats 或 cashier:revenue:view',
    xiaokeCommand: 'xiaoke.payment.daily_summary',
    whitelistRef: 'paymentDailySummary',
  },
  {
    name: 'payment category',
    summary: '指定门店指定日期按分类的销售构成（明细小计口径）；占比由调用方按 subtotal/同店合计计算',
    args: [STORE_ARG(true), DATE_ARG],
    endpoint: { method: 'GET', path: '/system/payment/stats/category-overview', query: { storeId: 'store', date: 'date' } },
    permissionHint: 'payment:stats 或 cashier:revenue:view',
    xiaokeCommand: 'xiaoke.payment.category_overview',
    whitelistRef: 'paymentCategoryOverview',
  },
  {
    name: 'product search',
    summary: '按关键词查询单店商品候选及基础价（不含实时库存）',
    args: [
      STORE_ARG(true),
      { name: 'keyword', flag: '--keyword', type: 'text', required: true, maxLength: 200, description: '商品名关键词（模糊匹配）' },
      { name: 'page', flag: '--page', type: 'int', required: false, min: 1, defaultValue: 1, description: '页码，默认 1；每页固定 20 条' },
    ],
    endpoint: { method: 'GET', path: '/system/product/options', query: { storeId: 'store', keyword: 'keyword' }, pagination: true },
    permissionHint: 'system:product:query',
    xiaokeCommand: 'xiaoke.product.options',
    whitelistRef: 'productOptions',
  },
  {
    name: 'product get',
    summary: '按 productId 查询商品名、分类、基础价与计量配置（不含库存）',
    args: [{ name: 'productId', flag: '<productId>', type: 'id', required: true, positional: true, description: '商品真实 ID（product search 返回的 id）' }],
    endpoint: { method: 'GET', path: '/system/product/{productId}', pathParams: { productId: 'productId' } },
    permissionHint: 'system:product:query',
    xiaokeCommand: 'xiaoke.product.detail',
    whitelistRef: 'productDetail',
  },
  {
    name: 'inventory alerts',
    summary: '指定门店的活跃低库存预警（按最近触发时间倒序）',
    args: [STORE_ARG(true)],
    endpoint: { method: 'GET', path: '/system/product/inventory-alert/list', query: { storeId: 'store' }, pagination: true },
    permissionHint: '登录即可（门店须在授权范围内）',
    xiaokeCommand: 'xiaoke.inventory.alerts',
    whitelistRef: 'inventoryAlerts',
  },
];

/** 入口命令名（koklam.mjs / bin/koklam.mjs 据此分发）：agent 三件套 + commands + skill + 8 条业务命令的首词。 */
export const AGENT_ENTRY_COMMANDS = new Set(['agent', 'commands', 'skill', ...COMMANDS.map((entry) => entry.name.split(' ')[0])]);

function invalidArg(message) {
  throw new ApiError(message, 'INVALID_ARGUMENT');
}

/** 参数校验：类型、必填、取值范围与注册表声明一致；错误信息带命令名与 flag，方便 Agent 修正。 */
function validateValue(spec, raw, commandName) {
  const fail = (reason) => invalidArg(`koklam ${commandName} 的 ${spec.flag} ${reason}`);
  if (typeof raw !== 'string' || raw.trim() === '' || raw.startsWith('--')) fail('需要一个非空值');
  switch (spec.type) {
    case 'text':
    case 'store':
      if (raw.length > spec.maxLength) fail(`长度不能超过 ${spec.maxLength}`);
      return raw;
    case 'date': {
      if (!DATE_PATTERN.test(raw)) fail('格式应为 YYYY-MM-DD');
      const parsed = new Date(`${raw}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) fail('不是真实存在的日期');
      return raw;
    }
    case 'int': {
      if (!/^\d+$/.test(raw)) fail('需要是整数');
      const value = Number(raw);
      if (value < spec.min || value > spec.max) fail(`取值范围为 ${spec.min}–${spec.max}`);
      return value;
    }
    case 'id':
      if (!ID_PATTERN.test(raw) || BigInt(raw) > LONG_MAX) fail('需要是十进制正整数 ID');
      return raw;
    default:
      fail('类型未定义');
  }
}

/**
 * 解析一条业务命令的参数：复用 parseSemArgs（--json、带值 flag、位置参数、未知 flag 拒绝），
 * 这里只补「重复 flag 拒绝」与逐项校验。返回 { values（按参数名）, json }。
 */
export function parseCommandArgs(entry, argv) {
  const valueFlags = entry.args.filter((spec) => !spec.positional).map((spec) => spec.flag);
  const positional = entry.args.filter((spec) => spec.positional).length;
  const seen = new Set();
  for (const arg of argv) {
    if (valueFlags.includes(arg)) {
      if (seen.has(arg)) invalidArg(`参数重复：${arg}`);
      seen.add(arg);
    }
  }
  let parsed;
  try {
    parsed = parseSemArgs(argv, { valueFlags, positional });
  } catch (err) {
    invalidArg(err.message);
  }
  const values = {};
  for (const spec of entry.args) {
    const raw = spec.positional ? parsed.rest[0] : parsed.flags[spec.name];
    if (raw === undefined) {
      if (spec.required) invalidArg(`koklam ${entry.name} 必须带 ${spec.flag} <值>`);
      if (spec.defaultValue !== undefined) values[spec.name] = spec.defaultValue;
      continue;
    }
    values[spec.name] = validateValue(spec, raw, entry.name);
  }
  return { values, json: Boolean(parsed.flags.json) };
}

/**
 * lib/api.mjs 的 httpJson 不暴露响应头；用装饰 fetch 的方式记录 context 头，不复制 HTTP 客户端。
 * 真实运行时 CLI 入口不注入 fetchImpl，这里必须默认到全局 fetch，否则所有业务命令都会变成 NETWORK_ERROR。
 */
function captureContextHeader(fetchImpl = fetch) {
  const state = { header: undefined };
  const wrapped = async (url, init) => {
    const res = await fetchImpl(url, init);
    state.header = res.headers.get('x-koklam-query-context');
    return res;
  };
  return { wrapped, state };
}

/** 执行一条业务命令：校验后的参数 → 解析 --store → 组装查询 → 请求 → 白名单裁剪。 */
export async function executeCommand(entry, { session, values, fetchImpl, language, version = CLI_VERSION }) {
  await assertAgentApiBase(session.apiBaseUrl);
  const capture = captureContextHeader(fetchImpl);
  const client = createAgentClient(session, { fetchImpl: capture.wrapped, language, version });
  const resolved = { ...values };
  if (resolved.store !== undefined) resolved.store = await resolveStoreArg(client, resolved.store);
  const pageNum = resolved.page ?? 1;
  const pageSize = PAGINATION.defaultPageSize;
  const query = {};
  for (const [param, argName] of Object.entries(entry.endpoint.query ?? {})) {
    if (resolved[argName] !== undefined) query[param] = resolved[argName];
  }
  if (entry.endpoint.pagination) Object.assign(query, { pageNum, pageSize });
  let urlPath = entry.endpoint.path;
  for (const [param, argName] of Object.entries(entry.endpoint.pathParams ?? {})) {
    urlPath = urlPath.replace(`{${param}}`, encodeURIComponent(resolved[argName]));
  }
  const res = await client.get(urlPath, query);
  return projectResult(res.data, WHITELISTS[entry.whitelistRef], {
    contextHeader: capture.state.header,
    pageNum,
    pageSize,
    storeId: resolved.store,
    productId: resolved.productId,
    days: resolved.days,
    date: resolved.date,
  });
}

// —— 稳定错误码与退出码（03_contract.md §6.4）——
export const EXIT_CODES = {
  NOT_LOGGED_IN: 3,
  AUTH_REQUIRED: 3,
  FORBIDDEN: 4,
  QR_EXPIRED: 4,
  QR_REJECTED: 4,
  UPSTREAM_REJECTED: 4,
  UPSTREAM_UNAVAILABLE: 5,
  STORE_AMBIGUOUS: 2,
  INVALID_ARGUMENT: 2,
  INVALID_RESPONSE: 5,
  NETWORK_ERROR: 5,
};

/**
 * 把任意异常收敛为 {code, message, detail?}：
 * HTTP 5xx / 429（含 HTTP 200 承载的 R.code ≥500）归 UPSTREAM_UNAVAILABLE（退出码 5，稍后可重试）；
 * 其余数字业务码归 UPSTREAM_REJECTED（退出码 4，不重试）。
 */
export function toAgentError(err) {
  if (err instanceof ApiError) {
    if (typeof err.code === 'string' && err.code in EXIT_CODES) {
      return err.detail === undefined ? { code: err.code, message: err.message } : { code: err.code, message: err.message, detail: err.detail };
    }
    if (err.code === 401) return { code: 'AUTH_REQUIRED', message: '会话未授权或已过期，请重新执行 koklam agent login' };
    if (err.code === 403) return { code: 'FORBIDDEN', message: err.message };
    if (err.code === 'NETWORK' || err.code === 'TIMEOUT') return { code: 'NETWORK_ERROR', message: err.message };
    if (err.code === 429 || err.code >= 500) return { code: 'UPSTREAM_UNAVAILABLE', message: err.message };
    if (typeof err.code === 'number') return { code: 'UPSTREAM_REJECTED', message: err.message };
  }
  return { code: 'INVALID_RESPONSE', message: err?.message ?? String(err) };
}

/** 复用 parseSemArgs 前先把布尔开关摘出来（它只认 --json），重复开关直接拒绝。 */
function parseAgentArgs(argv, { valueFlags = [], switches = [], positional = 0 } = {}) {
  const found = {};
  const remaining = [];
  for (const arg of argv) {
    if (switches.includes(arg)) {
      if (found[arg]) invalidArg(`参数重复：${arg}`);
      found[arg] = true;
    } else {
      remaining.push(arg);
    }
  }
  const seen = new Set();
  for (const arg of remaining) {
    if (valueFlags.includes(arg)) {
      if (seen.has(arg)) invalidArg(`参数重复：${arg}`);
      seen.add(arg);
    }
  }
  let parsed;
  try {
    parsed = parseSemArgs(remaining, { valueFlags, positional });
  } catch (err) {
    invalidArg(err.message);
  }
  return {
    flags: { ...parsed.flags, ...Object.fromEntries(Object.keys(found).map((key) => [key.slice(2), true])) },
    rest: parsed.rest,
    json: Boolean(parsed.flags.json),
  };
}

// —— 人读输出（默认模式）——
function pad(value, width) {
  const text = String(value ?? '-');
  let visible = 0;
  for (const ch of text) visible += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return text + ' '.repeat(Math.max(0, width - visible));
}

const money = (value) => (value === null || value === undefined ? '-' : value);

function printHuman(entry, result, out) {
  const data = result.data;
  const pageNote = data?.items && 'total' in data
    ? `共 ${data.total} 条（第 ${data.pageNum} 页，每页 ${data.pageSize} 条${data.hasMore ? '，还有更多' : ''}）`
    : null;
  switch (entry.whitelistRef) {
    case 'storeOptions':
      out(pageNote);
      for (const item of data.items) out(`${pad(item.id, 22)}${item.name}  status=${item.status ?? '-'}`);
      return;
    case 'dailySummary':
      out(`日期 ${money(data.date)}｜营业额 ${money(data.revenue)}｜订单数 ${money(data.orderCount)}｜客单价 ${money(data.avgTicket)}｜退款额 ${money(data.refundedAmount)}`);
      out(`口径：云端归档，时区 ${result.context.timeZone}，币种未知（currencyCode=null），金额为服务端原单位`);
      return;
    case 'recentTrend':
      for (const store of data.items) {
        out(`${store.storeName ?? ''}（store ${store.storeId}）`);
        for (const day of store.days) out(`  ${day.date}  营业额 ${money(day.revenue)}  订单 ${money(day.orderCount)}`);
      }
      return;
    case 'paymentDailySummary':
      out(`${pad('storeId', 22)}${pad('storeName', 20)}${pad('date', 12)}${pad('paidAmount', 12)}${pad('cash', 10)}${pad('credit', 10)}${pad('avg', 10)}orders`);
      for (const row of data.items) out(`${pad(row.storeId, 22)}${pad(row.storeName, 20)}${pad(row.date, 12)}${pad(money(row.paidAmount), 12)}${pad(money(row.cashAmount), 10)}${pad(money(row.creditAmount), 10)}${pad(money(row.averageAmount), 10)}${money(row.orderCount)}`);
      out(`口径：云端归档，时区 ${result.context.timeZone}，币种未知；不含找零、不扣退款，不代表渠道到账`);
      return;
    case 'paymentCategoryOverview':
      out(`${pad('storeName', 20)}${pad('categoryName', 24)}${pad('subtotal', 12)}orders`);
      for (const row of data.items) out(`${pad(row.storeName, 20)}${pad(row.categoryName, 24)}${pad(money(row.subtotal), 12)}${money(row.orderCount)}`);
      out(`口径：明细小计，时区 ${result.context.timeZone}，币种未知；占比请按 subtotal/同店合计计算`);
      return;
    case 'productOptions':
      out(pageNote);
      for (const item of data.items) out(`${pad(item.id, 22)}${item.productName ?? ''}  基础价 ${money(item.basePrice)}  ${item.priceUnitCode ?? ''}  saleMode=${money(item.saleMode)}`);
      return;
    case 'productDetail':
      for (const [key, value] of Object.entries(data)) out(`${key}: ${money(value)}`);
      return;
    case 'inventoryAlerts':
      out(pageNote);
      for (const item of data.items) out(`${pad(item.storeName, 20)}${item.name ?? ''}  可售 ${money(item.quantity)} / 阈值 ${money(item.threshold)} ${item.unit ?? ''}  (store ${item.storeId}, product ${item.productId})`);
      return;
    default:
      out(JSON.stringify(result, null, 2));
  }
}

/** koklam agent upgrade --check：只查询并提示，不下载、不替换任何文件（06_cli_skill.md §5）。 */
async function runUpgradeCheck(rest, { emit, deps, parse }) {
  const { flags } = parse(rest, { switches: ['--check'] });
  if (!flags.check) invalidArg('用法：koklam agent upgrade --check（只检查并提示，不下载、不自动替换）');
  const result = await agentUpgradeCheck({ fetchImpl: deps.fetchImpl, env: deps.env });
  if (flags.json) {
    emit(true, result);
    return 0;
  }
  deps.stdout(`当前版本 ${result.current}，npm 最新版本 ${result.latest}`);
  if (result.update_available === true) {
    deps.stdout(`有新版本：请按原安装方式重新安装（npm：npm install -g ${result.package}@${result.latest}；安装脚本：重新运行 install.sh 或 install.ps1）。本命令只提示，不会自动替换`);
  } else if (result.update_available === false) {
    deps.stdout('已是最新，无需更新');
  } else {
    deps.stdout(`无法比较版本号，请到 ${result.registry} 查看`);
  }
  return 0;
}

async function runAgent(sub, rest, ctx) {
  if (sub === 'upgrade') return runUpgradeCheck(rest, ctx);
  const { emit, deps, parse } = ctx;
  const { flags } = parse(rest, { switches: ['--begin', '--complete'] });
  const io = { fetchImpl: deps.fetchImpl, now: deps.now, sleepFn: deps.sleep, renderQr: deps.renderQr, stderr: deps.stderr, env: deps.env, version: deps.version };
  if (sub === 'login') {
    if (flags.begin && flags.complete) invalidArg('koklam agent login 的 --begin 与 --complete 不能同时使用');
    const { qr, result } = await agentLogin({ ...io, mode: flags.begin ? 'begin' : flags.complete ? 'complete' : 'blocking' });
    // stdout 只输出 JSON：二维码信息一行，登录结果一行（--begin 只有前者，--complete 只有后者）。
    if (qr) emit(flags.json, qr);
    if (result) emit(flags.json, result);
    return 0;
  }
  if (sub === 'status') {
    emit(flags.json, await agentStatus(io));
    return 0;
  }
  if (sub === 'logout') {
    const result = await agentLogout(io);
    if (!flags.json) deps.stderr('✓ 已退出登录');
    emit(flags.json, result);
    return 0;
  }
  invalidArg(`未知子命令：koklam agent ${sub ?? ''}（可用：login / status / logout / upgrade）`);
}

/** 人读用法片段：必填 `--flag <值>`，可选 `[--flag <值>]`，位置参数原样。 */
function usageOf(spec) {
  if (spec.positional) return spec.flag;
  const withValue = `${spec.flag} <值>`;
  return spec.required ? withValue : `[${withValue}]`;
}

function runCommands({ rest, emit, deps, parse }) {
  const { flags } = parse(rest, {});
  if (!flags.json) {
    for (const entry of COMMANDS) {
      const usage = entry.args.map(usageOf).join(' ');
      deps.stdout(`koklam ${entry.name}${usage ? ` ${usage}` : ''}`);
      deps.stdout(`  ${entry.summary}`);
      deps.stdout(`  权限：${entry.permissionHint}｜对应小柯：${entry.xiaokeCommand}`);
    }
    return 0;
  }
  emit(true, { commands: COMMANDS });
  return 0;
}

/**
 * --dir 只接受绝对路径（允许前导 ~ 用 os.homedir() 展开）。
 * 安装会清空 <dir>/koklam/，相对路径会让它落到当前工作目录，所以相对路径在校验阶段就拒绝，不创建、不删除任何东西。
 */
function resolveSkillDir(raw) {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
  if (!path.isAbsolute(raw)) invalidArg('koklam skill install 的 --dir 须为绝对路径（支持前导 ~），未创建或删除任何文件');
  return raw;
}

/** 只有目标目录的 SKILL.md frontmatter 声明 name: koklam 才允许清空覆盖，防止 --dir 指错把别的 Skill 目录删掉。 */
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

function runSkill(sub, rest, { emit, deps, parse }) {
  if (sub !== 'install') invalidArg('用法：koklam skill install [--dir <路径>]');
  const { flags } = parse(rest, { valueFlags: ['--dir'] });
  // 默认装到 Agent 通用 Skill 目录；Codex 用户可传 --dir ~/.codex/skills。显式传入时先过路径校验。
  const targetRoot = flags.dir === undefined ? path.join(os.homedir(), '.agents', 'skills') : resolveSkillDir(flags.dir);
  const target = path.join(targetRoot, 'koklam');
  // 已存在时只允许覆盖 koklam 自己的 Skill：升级后旧版本多出的参考文件要清掉，但别人的目录一个字节都不动。
  if (fs.existsSync(target)) {
    if (!isKoklamSkillDir(target)) invalidArg(`目标目录不是 koklam Skill，拒绝覆盖：${target}`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  installSkillFiles(target);
  if (!flags.json) deps.stderr(`✓ Skill 已安装到 ${target}`);
  emit(flags.json, { installed: true, dir: targetRoot, path: target });
  return 0;
}

/**
 * 商户 Agent 入口统一分发：agent login|status|logout、commands、skill install 与注册表业务命令。
 * 成功返回 0；失败时 --json 输出错误信封，非 --json 只在 stderr 打印 ✗，返回约定退出码。
 */
export async function runAgentCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((line) => console.log(line));
  const stderr = deps.stderr ?? ((line) => console.error(line));
  const io = { ...deps, stdout, stderr };
  const emit = (json, payload) => stdout(JSON.stringify(json ? { ok: true, data: payload } : payload));
  const [cmd, sub, ...rest] = argv;
  // --json 写在子命令之前（koklam agent --json status）也要走 JSON 信封，所以对整个 argv 判断一次。
  const jsonOutput = argv.includes('--json');
  try {
    if (cmd === 'agent') return await runAgent(sub, rest, { emit, deps: io, parse: parseAgentArgs });
    // commands 没有子命令，第二段就是它的参数（如 --json），不能被当成 sub 吞掉。
    if (cmd === 'commands') return runCommands({ rest: [sub, ...rest].filter((arg) => arg !== undefined), emit, deps: io, parse: parseAgentArgs });
    if (cmd === 'skill') return runSkill(sub, rest, { emit, deps: io, parse: parseAgentArgs });
    const entry = COMMANDS.find((item) => item.name === `${cmd} ${sub ?? ''}`);
    if (!entry) invalidArg(`未知商户命令：koklam ${cmd} ${sub ?? ''}（koklam commands 查看全部）`);
    const { values, json } = parseCommandArgs(entry, rest);
    const result = await executeCommand(entry, {
      session: loadAgentSession(),
      values,
      fetchImpl: deps.fetchImpl,
      language: deps.language,
      version: deps.version,
    });
    if (json) emit(true, result);
    else printHuman(entry, result, stdout);
    return 0;
  } catch (err) {
    const payload = toAgentError(err);
    if (jsonOutput) stdout(JSON.stringify({ ok: false, error: payload }));
    stderr(`✗ ${payload.message}`);
    return EXIT_CODES[payload.code];
  }
}
