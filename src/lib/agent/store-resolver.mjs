// --store 解析：接门店 ID 或名称。精确全名命中优先；无精确时模糊命中唯一可用；
// 多条命中报 STORE_AMBIGUOUS 并返回候选，不猜、不默认第一家（02_requirement.md §2.2）。
// 候选来自 /system/store/options（与小柯 xiaoke.store.options 同一接口、同一白名单），
// 只借它解析 ID，不扩大任何门店权限。
import { ApiError } from '../api.mjs';
import { WHITELISTS, projectResult } from './whitelists.mjs';

const ID_PATTERN = /^[1-9][0-9]{0,18}$/;
// 与小柯 paymentListByStoreName 的候选上限一致：候选未取全（hasMore）时不做唯一判定。
const CANDIDATE_PAGE_SIZE = 50;

export async function resolveStoreArg(client, storeArg) {
  if (ID_PATTERN.test(storeArg)) return storeArg;
  const pageNum = 1;
  const pageSize = CANDIDATE_PAGE_SIZE;
  const res = await client.get('/system/store/options', { keyword: storeArg, pageNum, pageSize });
  const page = projectResult(res.data, WHITELISTS.storeOptions, { pageNum, pageSize }).data;
  const exact = page.items.filter((item) => item.name === storeArg);
  const candidates = exact.length > 0 ? exact : page.items;
  if (candidates.length === 1 && !page.hasMore) return candidates[0].id;
  if (candidates.length === 0) {
    throw new ApiError(`找不到门店「${storeArg}」，请用 koklam store search --keyword 核对名称或改用门店 ID`, 'INVALID_ARGUMENT');
  }
  const names = candidates.map((item) => item.name).join('、');
  const err = new ApiError(
    page.hasMore
      ? `门店「${storeArg}」匹配到 ${page.total} 家，超出单页候选上限，请改用门店 ID 或更精确的名称`
      : `门店「${storeArg}」匹配到 ${candidates.length} 家（${names}），请改用门店 ID 或让用户从候选中选择`,
    'STORE_AMBIGUOUS',
  );
  err.detail = { candidates: candidates.map((item) => ({ id: item.id, name: item.name })) };
  throw err;
}
