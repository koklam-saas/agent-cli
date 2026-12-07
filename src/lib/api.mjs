// HTTP 层：统一 Bearer + Clientid + content-language 头、SSRF 私网拒绝、
// 手动重定向、超时、R{code,msg,data} / TableDataInfo{code,msg,data:{total,list}} 解包。
// fetchImpl 可注入，供测试用假服务器断言调用顺序与 CAS 值。
import { lookup } from 'node:dns/promises';
import net from 'node:net';

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

function isPrivateV4(ip) {
  const parts = ip.split('.').map(Number);
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isBadAddress(host) {
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (net.isIPv4(host)) return isPrivateV4(host);
  if (net.isIPv6(host)) {
    const h = host.replace(/^\[|\]$/g, '').toLowerCase();
    return h === '::' || h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  }
  return null; // 域名，需要解析后再判
}

/** 客户端 Cloud 端点边界：拒绝本机/私网地址（域名会预解析钉住全部结果）。 */
export async function assertPublicApiBase(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`API 地址不合法：${baseUrl}`);
  }
  const host = url.hostname;
  const literal = isBadAddress(host);
  if (literal === true) {
    throw new Error(`云端地址不允许指向本机或私网：${host}`);
  }
  if (literal === false) return;
  const addresses = await lookup(host, { all: true });
  for (const { address } of addresses) {
    if (isBadAddress(address)) {
      throw new Error(`云端地址 ${host} 解析到内网地址 ${address}，拒绝连接`);
    }
  }
}

/** 底层 JSON 请求：不做认证假设，登录等未授权调用也走这里。 */
export async function httpJson(url, { method = 'GET', headers = {}, body, fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError') throw new ApiError(`请求超时：${method} ${url}`, 'TIMEOUT');
    throw new ApiError(`网络错误：${method} ${url}（${err.message}）`, 'NETWORK');
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ApiError(`HTTP ${res.status} 返回非 JSON：${text.slice(0, 200)}`, res.status);
  }
  if (res.status === 401) {
    throw new ApiError('会话未授权或已过期，请重新执行 koklam login', 401);
  }
  if (!res.ok) {
    throw new ApiError(`HTTP ${res.status} ${json.msg ?? ''}`.trim(), res.status);
  }
  if (json && typeof json.code === 'number' && json.code !== 200) {
    throw new ApiError(`${json.msg ?? '业务失败'}（code ${json.code}）`, json.code);
  }
  return json;
}

/** 带会话的客户端。所有管理端接口都要求 Bearer + Clientid。 */
export function createClient(session, { fetchImpl = fetch } = {}) {
  const baseHeaders = {
    Authorization: `Bearer ${session.accessToken}`,
    Clientid: session.clientId,
    'content-language': 'zh_CN',
  };
  async function request(method, urlPath, { body, query, headers } = {}) {
    const url = new URL(session.apiBaseUrl + urlPath);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, String(v));
      }
    }
    return httpJson(url, { method, headers: { ...baseHeaders, ...headers }, body, fetchImpl });
  }
  return {
    request,
    get: (p, q) => request('GET', p, { query: q }),
    post: (p, body, headers) => request('POST', p, { body, headers }),
    put: (p, body) => request('PUT', p, { body }),
  };
}

/** 上传前核对既有权限清单，避免产生可提前阻止的托管半成品；写接口仍由服务端鉴权。 */
export async function requirePermissions(client, required) {
  const res = await client.get('/system/user/getInfo');
  const granted = res?.data?.permissions;
  if (res?.code !== 200 || !Array.isArray(granted) || granted.some((v) => typeof v !== 'string')) {
    throw new ApiError('当前权限响应无效，已停止操作', 'INVALID_RESPONSE');
  }
  // 与既有权限通配规则一致，星号可以匹配任意片段，其余字符按字面量处理。
  const patterns = granted.map((v) => new RegExp(`^${v.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`));
  const missing = required.filter((v) => !patterns.some((pattern) => pattern.test(v)));
  if (missing.length) throw new ApiError(`当前账号缺少权限：${missing.join(', ')}；未执行上传`, 403);
}

/** 完整读取既有分页接口；拒绝缺页或变化的总数，避免选错版本或遗漏推送目标。 */
export async function readAllPages(client, urlPath, query = {}) {
  const rows = [];
  const seen = new Set();
  let total;
  for (let pageNum = 1; ; pageNum++) {
    const res = await client.get(urlPath, { ...query, pageNum, pageSize: 100 });
    const page = res?.data;
    if (res?.code !== 200 || !Array.isArray(page?.list) || !Number.isSafeInteger(page.total) || page.total < 0) {
      throw new ApiError('分页响应无效，操作已停止', 'INVALID_RESPONSE');
    }
    if (total !== undefined && total !== page.total) {
      throw new ApiError('分页总数已变化，请重新查询后再操作', 'INVALID_RESPONSE');
    }
    total = page.total;
    for (const row of page.list) {
      if (row?.id == null || (typeof row.id === 'number' && !Number.isSafeInteger(row.id)) || seen.has(String(row.id))) throw new ApiError('分页记录 ID 无效或重复，请重新查询后再操作', 'INVALID_RESPONSE');
      seen.add(String(row.id));
    }
    rows.push(...page.list);
    if (rows.length === total) return rows;
    if (page.list.length === 0 || rows.length > total) {
      throw new ApiError('分页数据不完整，操作已停止', 'INVALID_RESPONSE');
    }
  }
}
