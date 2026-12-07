// koklam agent upgrade --check：只查询 npm 上的最新版本并提示，不下载、不替换任何文件。
import { ApiError } from '../api.mjs';
import { CLI_VERSION } from './agent-session.mjs';

/** 公开包名；本命令只查它的 latest，不读本地安装方式。 */
export const PACKAGE_NAME = '@koklam/agent-cli';
const DEFAULT_REGISTRIES = ['https://registry.npmjs.org', 'https://registry.npmmirror.com'];

/** 点分数字比较；任一边不是纯数字版本时返回 null（按「无法判断」处理，不误报有更新）。 */
function compareVersions(left, right) {
  const parse = (value) => (typeof value === 'string' && /^\d+(\.\d+)*$/.test(value) ? value.split('.').map(Number) : null);
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return null;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

async function fetchLatest(registry, fetchImpl) {
  const url = `${registry.replace(/\/+$/, '')}/${PACKAGE_NAME.replace('/', '%2F')}/latest`;
  const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  if (typeof body?.version !== 'string' || !body.version) throw new Error('响应缺少 version');
  return body.version;
}

/**
 * 返回 { package, current, latest, update_available, registry }。
 * registry 来源：KOKLAM_NPM_REGISTRY（调用方显式指定时只用它）；否则先官方源，失败再试 npmmirror。
 * 全部失败归 NETWORK_ERROR（退出码 5），文案说明不影响当前使用。
 */
export async function agentUpgradeCheck({ fetchImpl = fetch, env = process.env } = {}) {
  const override = env.KOKLAM_NPM_REGISTRY?.trim();
  const registries = override ? [override] : DEFAULT_REGISTRIES;
  const reasons = [];
  for (const registry of registries) {
    try {
      const latest = await fetchLatest(registry, fetchImpl);
      const compared = compareVersions(latest, CLI_VERSION);
      return {
        package: PACKAGE_NAME,
        current: CLI_VERSION,
        latest,
        update_available: compared === null ? null : compared > 0,
        registry,
      };
    } catch (err) {
      // fetch 的连接类错误把原因放在 cause 里（如 ECONNRESET / ENOTFOUND），逐层取到最有信息量的一层。
      reasons.push(`${registry}（${err?.cause?.code ?? err?.cause?.message ?? err?.code ?? err?.message ?? err}）`);
    }
  }
  throw new ApiError(`无法检查更新：${reasons.join('；')}。不影响当前使用，可稍后重试`, 'NETWORK_ERROR');
}
