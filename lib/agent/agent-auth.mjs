// 商户 Agent 登录链（06_cli_skill.md §2）：
//   create → 校验 koklam://agent-login?token= 前缀 → 渲染二维码（PNG + 终端）→ 每 2 秒轮询 status
//   → 已确认 exchange → enterTenant → 读取账号 → Agent 工具目录探针 → 落盘会话。
// 任一步失败都不落盘；stderr、错误信息、stdout 都不输出 token / loginTicket / browserNonce。
// --begin 在渲染后返回并暂存挑战参数；--complete 从轮询继续，120 秒后按过期清理。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApiError, httpJson } from '../api.mjs';
import {
  AGENT_CLIENT_ID,
  CLI_VERSION,
  assertAgentApiBase,
  buildUserAgent,
  clearAgentSession,
  clearPendingLogin,
  createAgentClient,
  loadAgentSession,
  loadPendingLogin,
  resolveAgentApiBaseUrl,
  resolveAgentDir,
  saveAgentSession,
  savePendingLogin,
} from './agent-session.mjs';
import { renderQrPng, renderQrTerminal } from './qrcode.mjs';

/** 轮询间隔与挑战时长上限都来自 create 响应的 expireIn（契约 120 秒）。 */
export const QR_POLL_INTERVAL_MS = 2000;
/** 服务端据此返回 agent 协议；前缀不符说明客户端行不是 agent 场景，按 INVALID_RESPONSE 拒绝。 */
export const AGENT_QR_PREFIX = 'koklam://agent-login?token=';
/** 探针：用当前授权范围的工具目录验证商户 Agent 会话。 */
export const PROBE_PATH = '/ai/agent/tools';

const STATUS_PENDING = 0;
const STATUS_CONFIRMED = 1;
const STATUS_EXPIRED = 2;
const STATUS_REJECTED = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 默认渲染：PNG 写到会话目录供 Agent 直接展示，终端二维码供终端型 Agent。
 * 编码器是零依赖自实现（./qrcode.mjs），干净检出（无 node_modules）也能直接渲染。
 */
async function defaultRenderQr({ filePath, content }) {
  fs.writeFileSync(filePath, renderQrPng(content, { size: 480, margin: 2 }));
  return renderQrTerminal(content);
}

/** 手机确认页展示用："<系统> <版本>/<架构>"，服务端限制 64 字符。 */
function describeOs() {
  return `${os.type()} ${os.release()}/${os.arch()}`.slice(0, 64);
}

/** 匿名请求只带 clientId：服务端据此判定 agent 场景并校验客户端行。 */
function anonymousHeaders(version) {
  return { clientId: AGENT_CLIENT_ID, 'User-Agent': buildUserAgent(version) };
}

function invalidResponse(message) {
  throw new ApiError(message, 'INVALID_RESPONSE');
}

/**
 * 登录链错误脱敏：httpJson 的网络 / 超时消息会把整条 URL 带进 message，而状态请求的查询串就是 qrToken + browserNonce。
 * 这里把 URL 换成 origin + path 再重抛，保留 method、路径与失败原因，lib/api.mjs 不动。
 */
function redactUrl(err, url) {
  if (!(err instanceof ApiError)) return err;
  const safe = `${url.origin}${url.pathname}`;
  return new ApiError(err.message.split(url.href).join(safe), err.code);
}

async function createChallenge({ apiBaseUrl, fetchImpl, version, agentGrantId }) {
  const browserNonce = crypto.randomBytes(32).toString('hex');
  const body = { browserNonce, browser: `koklam CLI ${version}`.slice(0, 64), os: describeOs(), agentGrantId };
  const res = await httpJson(new URL('/auth/web/qr/create', apiBaseUrl), {
    method: 'POST',
    headers: anonymousHeaders(version),
    body,
    fetchImpl,
  });
  const data = res?.data;
  if (
    !data || typeof data.qrToken !== 'string' || !data.qrToken
    || typeof data.qrContent !== 'string' || !data.qrContent.startsWith(AGENT_QR_PREFIX)
    || !Number.isSafeInteger(data.expireIn) || data.expireIn <= 0
  ) {
    invalidResponse('登录挑战响应不符合 agent 约定（qrContent 须以 koklam://agent-login?token= 开头）');
  }
  return { qrToken: data.qrToken, qrContent: data.qrContent, expireIn: data.expireIn, browserNonce };
}

/** 轮询到已确认为止；状态 2/3 直接按稳定错误码返回。倒计时只写 stderr。 */
async function waitForConfirmation(pending, { fetchImpl, now, sleepFn, stderr, version }) {
  const statusUrl = new URL('/auth/web/qr/status', pending.apiBaseUrl);
  statusUrl.searchParams.set('qrToken', pending.qrToken);
  statusUrl.searchParams.set('browserNonce', pending.browserNonce);
  for (;;) {
    const res = await httpJson(statusUrl, { headers: anonymousHeaders(version), fetchImpl }).catch((err) => {
      throw redactUrl(err, statusUrl);
    });
    const data = res?.data;
    if (!data || !Number.isSafeInteger(data.status) || data.status < STATUS_PENDING || data.status > STATUS_REJECTED) {
      invalidResponse('二维码状态响应不符合约定');
    }
    if (data.status === STATUS_EXPIRED) throw new ApiError('二维码已过期，请重新执行 koklam agent login --grant <id>', 'QR_EXPIRED');
    if (data.status === STATUS_REJECTED) throw new ApiError('登录请求已在 Koklam App 中被拒绝', 'QR_REJECTED');
    if (data.status === STATUS_CONFIRMED) {
      if (typeof data.loginTicket !== 'string' || !data.loginTicket) invalidResponse('已确认状态缺少 loginTicket');
      return data.loginTicket;
    }
    const remainingMs = pending.expiresAt - now();
    if (remainingMs <= 0) throw new ApiError('等待确认超时，二维码已过期，请重新执行 koklam agent login --grant <id>', 'QR_EXPIRED');
    stderr(`二维码剩余约 ${Math.ceil(remainingMs / 1000)} 秒，请用 Koklam App 扫一扫并确认登录`);
    await sleepFn(Math.min(QR_POLL_INTERVAL_MS, remainingMs));
  }
}

/** 换票 → 进商户 → 读账号 → 探针；返回待落盘的会话对象，不在这里写文件。 */
async function establishSession(pending, loginTicket, { fetchImpl, now, version }) {
  const exchangedAt = now();
  const res = await httpJson(new URL('/auth/web/qr/exchange', pending.apiBaseUrl), {
    method: 'POST',
    headers: anonymousHeaders(version),
    body: { qrToken: pending.qrToken, browserNonce: pending.browserNonce, loginTicket },
    fetchImpl,
  });
  const data = res?.data;
  if (
    !data || typeof data.accessToken !== 'string' || !data.accessToken
    || typeof data.tenantId !== 'string' || !data.tenantId
    || !Number.isSafeInteger(data.expireIn) || data.expireIn <= 0
  ) {
    invalidResponse('换票响应缺少 accessToken / tenantId / expireIn');
  }
  const session = {
    apiBaseUrl: pending.apiBaseUrl,
    clientId: AGENT_CLIENT_ID,
    tenantId: data.tenantId,
    account: '',
    accessToken: data.accessToken,
    savedAt: new Date(now()).toISOString(),
    cliVersion: version,
    expiresAt: new Date(exchangedAt + data.expireIn * 1000).toISOString(),
  };
  const client = createAgentClient(session, { fetchImpl, version });
  // 用确认时的商户编码进商户态；账号名从 getInfo 读取，不信任客户端输入。
  await client.post('/auth/enterTenant', { tenantId: data.tenantId });
  const info = await client.get('/system/user/getInfo');
  const userName = info?.data?.user?.userName;
  if (typeof userName !== 'string' || !userName) invalidResponse('用户信息响应缺少 userName');
  session.account = userName;
  await checkToolCatalog(client);
  session.savedAt = new Date(now()).toISOString();
  return session;
}

async function completeLogin({ pending, fetchImpl, now, sleepFn, stderr, version }) {
  await assertAgentApiBase(pending.apiBaseUrl);
  try {
    const loginTicket = await waitForConfirmation(pending, { fetchImpl, now, sleepFn, stderr, version });
    const session = await establishSession(pending, loginTicket, { fetchImpl, now, version });
    saveAgentSession(session);
    clearPendingLogin();
    return {
      logged_in: true,
      tenant_id: session.tenantId,
      user_name: session.account,
      expires_in: Math.max(0, Math.floor((Date.parse(session.expiresAt) - now()) / 1000)),
    };
  } catch (err) {
    // 只有确定性结局才清理暂存；网络类失败保留暂存，允许 120 秒内重试 --complete。
    if (err instanceof ApiError && ['QR_EXPIRED', 'QR_REJECTED'].includes(err.code)) clearPendingLogin();
    throw err;
  }
}

/**
 * koklam agent login --grant <id> [--begin]，或 koklam agent login --complete
 * 返回 { qr, result }：qr 为二维码信息（begin 必有、complete 无），result 为登录结果（begin 无）。
 */
export async function agentLogin({
  mode = 'blocking',
  agentGrantId,
  fetchImpl,
  now = Date.now,
  sleepFn = sleep,
  renderQr = defaultRenderQr,
  stderr = console.error,
  env = process.env,
  version = CLI_VERSION,
} = {}) {
  if (mode === 'complete') {
    const pending = loadPendingLogin();
    if (pending.expiresAt <= now()) {
      clearPendingLogin();
      throw new ApiError('待完成的登录已超过 120 秒，请重新执行 koklam agent login --begin --grant <id>', 'QR_EXPIRED');
    }
    return { result: await completeLogin({ pending, fetchImpl, now, sleepFn, stderr, version }) };
  }
  if (typeof agentGrantId !== 'string' || !agentGrantId.trim()) {
    throw new ApiError('发起商户 Agent 登录必须提供已分配的授权 ID：--grant <id>', 'INVALID_ARGUMENT');
  }
  const apiBaseUrl = resolveAgentApiBaseUrl(env);
  await assertAgentApiBase(apiBaseUrl);
  // 新挑战开始即作废上一轮暂存，避免两个挑战同时等待确认。
  clearPendingLogin();
  const createdAt = now();
  const challenge = await createChallenge({ apiBaseUrl, fetchImpl, version, agentGrantId });
  const qrImagePath = path.join(resolveAgentDir(), `qr-${createdAt}.png`);
  // 写二维码 PNG 前先建好会话目录；会话目录只允许当前用户访问。
  fs.mkdirSync(resolveAgentDir(), { recursive: true, mode: 0o700 });
  const terminal = await renderQr({ filePath: qrImagePath, content: challenge.qrContent });
  stderr(terminal);
  stderr(`二维码已保存：${qrImagePath}\n请用 Koklam App 扫一扫并确认登录（不要替用户确认）。`);
  const qr = { qr_image_path: qrImagePath, qr_content: challenge.qrContent, expires_in: challenge.expireIn };
  const pending = {
    apiBaseUrl,
    qrToken: challenge.qrToken,
    browserNonce: challenge.browserNonce,
    createdAt,
    expiresAt: createdAt + challenge.expireIn * 1000,
    qrImagePath,
  };
  if (mode === 'begin') {
    savePendingLogin(pending);
    return { qr };
  }
  return { qr, result: await completeLogin({ pending, fetchImpl, now, sleepFn, stderr, version }) };
}

async function checkToolCatalog(client) {
  const response = await client.get(PROBE_PATH);
  if (response?.code !== 200 || !Array.isArray(response.data)) {
    invalidResponse('云端 Agent 工具目录响应不符合约定');
  }
}

/** 探针：用保存的会话验证商户态仍可用。 */
async function probe(session, { fetchImpl, version }) {
  await assertAgentApiBase(session.apiBaseUrl);
  await checkToolCatalog(createAgentClient(session, { fetchImpl, version }));
}

/**
 * koklam agent status：无会话输出 logged_in:false（退出码 0）；探活成功输出 logged_in:true。
 * 只有探针明确返回 401 才视为商户态失效：删除本地会话并输出 logged_in:false。
 * 网络错误、403、5xx 等失败并不能证明会话作废，此时保留会话文件并原样抛出，
 * 由 CLI 入口输出 {ok:false,error} 信封（NETWORK_ERROR / FORBIDDEN / UPSTREAM_REJECTED 等，退出码沿用错误码），不输出 logged_in。
 */
export async function agentStatus({ fetchImpl, now = Date.now, stderr = console.error, version = CLI_VERSION } = {}) {
  let session;
  try {
    session = loadAgentSession();
  } catch (err) {
    if (err instanceof ApiError && err.code === 'NOT_LOGGED_IN') return { logged_in: false };
    throw err;
  }
  try {
    await probe(session, { fetchImpl, version });
  } catch (err) {
    // 仅 401 能证明商户态已失效；网络抖动或上游拒绝时删会话会逼商户重新扫码，所以只对 401 清理，其余原样抛出。
    if (!(err instanceof ApiError && err.code === 401)) throw err;
    clearAgentSession();
    stderr('会话已失效，本地会话已清除，请重新执行 koklam agent login --grant <id>');
    return { logged_in: false };
  }
  return {
    logged_in: true,
    tenant_id: session.tenantId,
    user_name: session.account,
    expires_in: Math.max(0, Math.floor((Date.parse(session.expiresAt) - now()) / 1000)),
  };
}

/** koklam agent logout：云端登出失败不阻断，本地会话与暂存挑战一律删除。 */
export async function agentLogout({ fetchImpl, stderr = console.error, version = CLI_VERSION } = {}) {
  let session;
  try {
    session = loadAgentSession();
  } catch (err) {
    if (!(err instanceof ApiError && err.code === 'NOT_LOGGED_IN')) throw err;
  }
  if (session) {
    try {
      await assertAgentApiBase(session.apiBaseUrl);
      await httpJson(new URL('/auth/logout', session.apiBaseUrl), {
        method: 'POST',
        headers: { ...anonymousHeaders(version), Authorization: `Bearer ${session.accessToken}` },
        fetchImpl,
      });
    } catch (err) {
      stderr(`云端登出未成功（${err.message}），继续删除本地会话`);
    }
  }
  clearAgentSession();
  clearPendingLogin();
  return { logged_out: true };
}
