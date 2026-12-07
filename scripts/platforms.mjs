// 平台表：构建产物目录名、npm 平台包、os/cpu 限制。构建、打 Release 资产、打 npm 包共用这一份。
// packages/main/launcher/koklam.mjs 里另有一份同名映射：启动器随 npm 包分发，不能依赖本仓库的文件。
import fs from 'node:fs';
import path from 'node:path';

export const PLATFORMS = [
  { key: 'darwin-arm64', os: 'darwin', arch: 'arm64', label: 'macOS（Apple 芯片）' },
  { key: 'darwin-x64', os: 'darwin', arch: 'x64', label: 'macOS（Intel）' },
  { key: 'linux-x64', os: 'linux', arch: 'x64', label: 'Linux（x64）' },
  { key: 'linux-arm64', os: 'linux', arch: 'arm64', label: 'Linux（arm64）' },
  { key: 'win32-x64', os: 'win32', arch: 'x64', label: 'Windows（x64）' },
];

/** Release 资产与 npm 平台包都按 <platform>-<arch> 命名，与 Node 的 process.platform-arch 一致。 */
export const platformPackageName = (key) => `@koklam/agent-cli-${key}`;

export const binaryName = (os) => (os === 'win32' ? 'koklam.exe' : 'koklam');

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 可发布主包的清单：版本号的唯一事实源。 */
export function readMainPackage(repoRoot) {
  const manifest = readJson(path.join(repoRoot, 'packages', 'main', 'package.json'));
  if (!manifest?.name || !manifest?.version) {
    throw new Error('读不到 packages/main/package.json 的 name / version');
  }
  return manifest;
}

/** 主包声明的平台可选依赖必须与平台表逐项一致、版本等于主包版本，否则 npm 装不到当前平台的二进制。 */
export function assertPlatformDependencies(mainPackage) {
  const declared = mainPackage.optionalDependencies ?? {};
  const expected = Object.fromEntries(PLATFORMS.map(({ key }) => [platformPackageName(key), mainPackage.version]));
  const problems = [];
  for (const [name, version] of Object.entries(expected)) {
    if (declared[name] === undefined) problems.push(`缺少 ${name}`);
    else if (declared[name] !== version) problems.push(`${name} 版本为 ${declared[name]}，应为 ${version}`);
  }
  for (const name of Object.keys(declared)) {
    if (!(name in expected)) problems.push(`多出未知平台包 ${name}`);
  }
  if (problems.length) {
    throw new Error(`packages/main/package.json 的 optionalDependencies 与平台表不一致：${problems.join('；')}`);
  }
}
