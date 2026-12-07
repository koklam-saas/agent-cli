// 每条命令的输出字段白名单：逐条对照 ruoyi-ai-mcp 同名小柯命令的投影
// （OperatingQueryApiClient.Fields / DailySummaryCommand / RecentTrendCommand / OperatingQueryApiClient.context）。
// 未声明的字段即使接口返回也一律丢弃；类型不符按 INVALID_RESPONSE 拒绝，不截取字段伪装成功。
//
// 类型约定（与 Cloud HTTP 契约一致）：
//   ids     → 十进制字符串（bigint 主键，框架可能按安全范围序列化为数字或字符串，两者都接受）
//   amounts → Cloud 原金额十进制字符串；上游是 JSON 数字时拒绝（数字已可能丢失精度，与 MCP 口径一致）
//   integers → JSON 整数（状态码、计数、分页）
//   longs   → 服务端 Long，输出为十进制字符串（与 MCP 对 PRODUCT_DETAIL.longIntegers 的处理一致）
//   texts   → 字符串或 null
import { ApiError } from '../api.mjs';

/** 单个字段投影：缺失为 null，不补零；类型不符直接 INVALID_RESPONSE。 */
function invalid(field) {
  throw new ApiError(`响应字段 ${field} 不符合约定结构`, 'INVALID_RESPONSE');
}

function absent(value) {
  return value === null || value === undefined;
}

const LONG_MAX = 9223372036854775807n;
const ID_PATTERN = /^[1-9][0-9]*$/;
const LONG_PATTERN = /^-?(0|[1-9][0-9]*)$/;
const AMOUNT_PATTERN = /^-?\d+(\.\d+)?$/;

function toId(value, field) {
  if (absent(value)) return null;
  const text = typeof value === 'number'
    ? (Number.isSafeInteger(value) ? String(value) : null)
    : (typeof value === 'string' ? value : null);
  if (text === null || !ID_PATTERN.test(text) || BigInt(text) > LONG_MAX) invalid(field);
  return text;
}

function toAmount(value, field) {
  if (absent(value)) return null;
  if (typeof value !== 'string' || !AMOUNT_PATTERN.test(value)) invalid(field);
  return value;
}

function toInteger(value, field) {
  if (absent(value)) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalid(field);
  return value;
}

function toLongText(value, field) {
  if (absent(value)) return null;
  const text = typeof value === 'number'
    ? (Number.isSafeInteger(value) ? String(value) : null)
    : (typeof value === 'string' ? value : null);
  if (text === null || !LONG_PATTERN.test(text) || BigInt(text) > LONG_MAX || BigInt(text) < -LONG_MAX - 1n) invalid(field);
  return text;
}

function toText(value, field) {
  if (absent(value)) return null;
  if (typeof value !== 'string') invalid(field);
  return value;
}

/** 行主键（首个 id 字段）必须存在：缺主键的对象不能作为成功候选或明细。 */
function projectRow(row, whitelist, { requirePrimaryKey = true } = {}) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('row');
  const rename = whitelist.rename ?? {};
  const out = {};
  const write = (name, value) => {
    out[rename[name] ?? name] = value;
  };
  whitelist.ids.forEach((name, index) => {
    const value = toId(row[name], name);
    if (index === 0 && requirePrimaryKey && value === null) invalid(name);
    write(name, value);
  });
  whitelist.amounts.forEach((name) => write(name, toAmount(row[name], name)));
  whitelist.integers.forEach((name) => write(name, toInteger(row[name], name)));
  whitelist.longs.forEach((name) => write(name, toLongText(row[name], name)));
  whitelist.texts.forEach((name) => write(name, toText(row[name], name)));
  return out;
}

/**
 * 分页投影：对齐 OperatingQueryApiClient.page()。
 * list 必须是数组且不超过 pageSize；total 不得小于本页行数；请求页越过末页却返回非空行
 * （框架 overflow 回到第一页）按参数错误拒绝，不把实际第一页标成请求的页码。
 */
function projectPage(data, whitelist, { pageNum, pageSize }) {
  const list = data?.list;
  const rawTotal = data?.total;
  const total = typeof rawTotal === 'string' && LONG_PATTERN.test(rawTotal) ? Number(rawTotal) : rawTotal;
  if (!Array.isArray(list) || list.length > pageSize) invalid('list');
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < list.length) invalid('total');
  if (total > 0 && (pageNum - 1) * pageSize >= total && list.length > 0) {
    throw new ApiError(`第 ${pageNum} 页已越过末页（共 ${total} 条）`, 'INVALID_ARGUMENT');
  }
  return {
    items: list.map((row) => projectRow(row, whitelist)),
    total,
    pageNum,
    pageSize,
    hasMore: pageNum * pageSize < total,
  };
}

// —— 经营查询 context（X-Koklam-Query-Context 响应头，Base64(UTF-8 JSON)）——
// 键集合与 OperatingQueryApiClient.CONTEXT_KEYS 成对维护；缺头或缺键按 INVALID_RESPONSE 拒绝，
// 因为没有 context 就无法核对实际范围、时区与币种，不能把请求参数当作已生效的事实。
const CONTEXT_ID_KEYS = ['requestedStoreId', 'requestedShiftId', 'effectiveStoreId', 'effectiveOperatorId', 'effectiveShiftId', 'effectiveDeviceId'];
const CONTEXT_TEXT_KEYS = ['queriedAt', 'timeZone', 'date', 'startTime', 'endTime', 'timeField'];
const CONTEXT_CONSTANT = { source: 1, amountUnit: 1, archiveCompleteness: 0 };
const CONTEXT_NULL_KEYS = ['currencyCode', 'delaySeconds'];
const FACT_TEXT_KEYS = ['lastReceivedAt', 'lastHandledAt'];
const FACT_COUNT_KEYS = ['receivedEventCount', 'pendingEventCount', 'handledEventCount', 'archiveOnlyEventCount', 'failedEventCount'];
const CONTEXT_KEYS = [...CONTEXT_TEXT_KEYS, ...CONTEXT_ID_KEYS, ...Object.keys(CONTEXT_CONSTANT), ...CONTEXT_NULL_KEYS, 'warnings', 'reportingFacts'];

function constant(node, key, expected) {
  const value = node[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value !== expected) invalid(`context.${key}`);
  return expected;
}

function decodeContext(header) {
  if (typeof header !== 'string' || !header) invalid('X-Koklam-Query-Context');
  let node;
  try {
    node = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    invalid('X-Koklam-Query-Context');
  }
  if (!node || typeof node !== 'object' || Array.isArray(node) || CONTEXT_KEYS.some((key) => !(key in node))) {
    invalid('context');
  }
  const out = { source: constant(node, 'source', CONTEXT_CONSTANT.source) };
  for (const key of CONTEXT_TEXT_KEYS) out[key] = toText(node[key], `context.${key}`);
  if (out.queriedAt === null || out.timeZone === null) invalid('context.queriedAt');
  for (const key of CONTEXT_ID_KEYS) out[key] = toId(node[key], `context.${key}`);
  out.amountUnit = constant(node, 'amountUnit', CONTEXT_CONSTANT.amountUnit);
  for (const key of CONTEXT_NULL_KEYS) {
    if (node[key] !== null) invalid(`context.${key}`);
    out[key] = null;
  }
  out.archiveCompleteness = constant(node, 'archiveCompleteness', CONTEXT_CONSTANT.archiveCompleteness);
  if (!Array.isArray(node.warnings) || node.warnings.some((code) => typeof code !== 'number' || !Number.isSafeInteger(code) || code < 1 || code > 7)) {
    invalid('context.warnings');
  }
  out.warnings = node.warnings;
  if (!Array.isArray(node.reportingFacts)) invalid('context.reportingFacts');
  out.reportingFacts = node.reportingFacts.map((fact) => {
    if (!fact || typeof fact !== 'object' || Array.isArray(fact)) invalid('context.reportingFacts');
    const item = { storeId: toId(fact.storeId, 'reportingFacts.storeId') };
    if (item.storeId === null) invalid('reportingFacts.storeId');
    for (const key of FACT_TEXT_KEYS) item[key] = toText(fact[key], `reportingFacts.${key}`);
    for (const key of FACT_COUNT_KEYS) {
      const count = toInteger(fact[key], `reportingFacts.${key}`);
      if (count === null || count < 0) invalid(`reportingFacts.${key}`);
      item[key] = count;
    }
    return item;
  });
  return out;
}

/** 经营查询结果统一为 {context, data}；候选/详情类为 {source:2, data}。 */
export const WHITELISTS = {
  storeOptions: {
    xiaokeCommand: 'xiaoke.store.options',
    alignedTo: 'OperatingQueryApiClient.STORE_OPTION + options()（storeName 改名为 name）',
    shape: 'paged',
    source: 2,
    ids: ['id'],
    amounts: [],
    integers: [],
    longs: [],
    texts: ['storeName', 'status'],
    rename: { storeName: 'name' },
  },
  dailySummary: {
    xiaokeCommand: 'xiaoke.stats.daily_summary',
    alignedTo: 'DailySummaryCommand payload（date/revenue/orderCount/avgTicket/refundedAmount + context）',
    shape: 'single',
    context: true,
    ids: [],
    amounts: ['revenue', 'avgTicket', 'refundedAmount'],
    integers: ['orderCount'],
    longs: [],
    texts: ['date'],
  },
  recentTrend: {
    xiaokeCommand: 'xiaoke.stats.recent_trend',
    alignedTo: 'RecentTrendCommand items[{storeId, storeName, days[{date, revenue, orderCount}]}] + context',
    shape: 'trend',
    context: true,
    rowLimit: 50,
    ids: ['storeId'],
    amounts: [],
    integers: [],
    longs: [],
    texts: ['storeName'],
    days: { ids: [], amounts: ['revenue'], integers: ['orderCount'], longs: [], texts: ['date'] },
  },
  paymentDailySummary: {
    xiaokeCommand: 'xiaoke.payment.daily_summary',
    alignedTo: 'OperatingQueryApiClient.SUMMARY（dailySummaryRows，按店逐行）',
    shape: 'rows',
    context: true,
    rowLimit: 50,
    scopeByStore: true,
    rowDate: true,
    rowKey: ['storeId'],
    ids: ['storeId'],
    amounts: ['paidAmount', 'cashAmount', 'creditAmount', 'averageAmount', 'totalAmount', 'discountAmount', 'depositAmount'],
    integers: ['orderCount'],
    longs: [],
    texts: ['date', 'storeName'],
  },
  paymentCategoryOverview: {
    xiaokeCommand: 'xiaoke.payment.category_overview',
    alignedTo: 'OperatingQueryApiClient.CATEGORY（categoryRows，按店逐分类一行）',
    shape: 'rows',
    context: true,
    rowLimit: 200,
    scopeByStore: true,
    allowEmpty: true,
    rowKey: ['storeId', 'categoryId'],
    ids: ['storeId', 'categoryId'],
    amounts: ['subtotal'],
    integers: ['orderCount'],
    longs: [],
    texts: ['storeName', 'categoryName'],
  },
  productOptions: {
    xiaokeCommand: 'xiaoke.product.options',
    alignedTo: 'OperatingQueryApiClient.PRODUCT_OPTION',
    shape: 'paged',
    source: 2,
    scopeByStore: true,
    ids: ['id', 'storeId'],
    amounts: ['basePrice'],
    integers: ['saleMode'],
    longs: [],
    texts: ['productName', 'productType', 'priceUnitCode', 'status'],
  },
  productDetail: {
    xiaokeCommand: 'xiaoke.product.detail',
    alignedTo: 'OperatingQueryApiClient.PRODUCT_DETAIL（id 必须等于请求的 productId；longIntegers 转字符串）',
    shape: 'single',
    source: 2,
    ids: ['id', 'storeId', 'categoryId'],
    amounts: ['basePrice'],
    integers: ['saleMode'],
    longs: ['minWeightGrams', 'maxWeightGrams', 'weightStepGrams'],
    texts: ['productName', 'categoryName', 'priceUnitCode', 'status'],
  },
  inventoryAlerts: {
    xiaokeCommand: 'xiaoke.inventory.alerts',
    alignedTo: 'OperatingQueryApiClient.INVENTORY_ALERT',
    shape: 'paged',
    source: 2,
    scopeByStore: true,
    ids: ['storeId', 'productId'],
    amounts: [],
    integers: [],
    longs: ['quantity', 'threshold', 'detectedAt'],
    texts: ['storeName', 'specId', 'name', 'unit'],
  },
};

/**
 * 按白名单把接口 data 投影为命令输出。
 * @param data R.data
 * @param whitelist WHITELISTS 中的一项
 * @param options { contextHeader, pageNum, pageSize, storeId, productId, days, date }
 */
export function projectResult(data, whitelist, { contextHeader, pageNum, pageSize, storeId, productId, days, date } = {}) {
  if (whitelist.context) {
    const context = decodeContext(contextHeader);
    // 范围核对：显式指定门店时请求/生效范围都必须是该店；未指定时不得被收窄到单店。
    if (storeId) {
      if (context.requestedStoreId !== storeId || context.effectiveStoreId !== storeId) invalid('context.effectiveStoreId');
    } else if (context.requestedStoreId !== null || context.effectiveStoreId !== null) {
      invalid('context.effectiveStoreId');
    }
    if (whitelist.shape === 'single') {
      const projected = projectRow(data, whitelist, { requirePrimaryKey: false });
      // 概览日期必须与 context 一致，显式请求的日期不允许被服务端偷换。
      if (projected.date !== context.date || (date !== undefined && projected.date !== date)) invalid('date');
      return { context, data: projected };
    }
    if (!Array.isArray(data) || data.length > whitelist.rowLimit || (whitelist.shape === 'rows' && !whitelist.allowEmpty && data.length === 0)) {
      invalid('data');
    }
    if (whitelist.shape === 'rows') {
      const rows = data.map((row) => projectRow(row, whitelist));
      if (rows.some((row) => row.storeId !== storeId)) invalid('storeId');
      if (whitelist.rowDate && rows.some((row) => row.date !== context.date || (date !== undefined && row.date !== date))) invalid('date');
      // 行主键（门店 / 门店+分类）不得重复，重复行说明服务端返回了异常行集。
      const rowKeys = new Set(rows.map((row) => whitelist.rowKey.map((key) => row[key]).join('|')));
      if (rowKeys.size !== rows.length) invalid('items');
      return { context, data: { items: rows } };
    }
    const stores = data.map((row) => projectRow(row, whitelist));
    const storeIds = new Set(stores.map((row) => row.storeId));
    // 指定门店恰一条该店序列；全店模式每店一条且不重复。
    if (storeId ? stores.length !== 1 || stores[0].storeId !== storeId : storeIds.size !== stores.length) {
      invalid('items');
    }
    return {
      context,
      data: {
        items: stores.map((row, index) => {
          // 每店天数必须等于请求的 days，否则服务端偷换了统计窗口。
          const rawDays = data[index].days;
          if (!Array.isArray(rawDays) || rawDays.length !== days) invalid('days');
          return {
            storeId: row.storeId,
            storeName: row.storeName,
            days: rawDays.map((day) => projectRow(day, whitelist.days, { requirePrimaryKey: false })),
          };
        }),
      },
    };
  }
  if (whitelist.shape === 'paged') {
    const page = projectPage(data, whitelist, { pageNum, pageSize });
    // 指定门店时本页每一行都必须属于该店，不能混入其他门店。
    if (whitelist.scopeByStore && storeId && page.items.some((item) => item.storeId !== storeId)) invalid('storeId');
    return { source: whitelist.source, data: page };
  }
  const projected = projectRow(data, whitelist);
  if (productId && projected.id !== productId) invalid('id');
  return { source: whitelist.source, data: projected };
}
