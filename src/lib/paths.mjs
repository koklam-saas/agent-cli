// 会话目录解析。独立成模块是为了让商户公开包（lib/agent/*）不必连带打包 lib/config.mjs 里的运维默认配置。
import os from 'node:os';
import path from 'node:path';

/** 会话目录调用时解析（非模块加载时），保证 KOKLAM_SESSION_DIR 在任意 import 时机注入都生效。 */
export function resolveKoklamDir() {
  return process.env.KOKLAM_SESSION_DIR ?? path.join(os.homedir(), '.koklam');
}
