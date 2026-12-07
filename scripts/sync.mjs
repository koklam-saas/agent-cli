#!/usr/bin/env node
// 从私有仓库同步「商户命令子集」到公开仓库 src/ 与 doubao-plugin/。
// 用法：node scripts/sync.mjs [私有仓库路径，默认 ~/Documents/project/koklam-cli]
// 同步后做两项边界校验：① 公开包的模块闭包必须全部落在同步清单内；② 不得出现运维侧常量与路径。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './platforms.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const sourceRoot = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Documents', 'project', 'koklam-cli'));
const srcRoot = path.join(repoRoot, 'src');

/** 公开包的模块闭包：清单之外的相对 import 会让同步校验失败。 */
const FILES = [
  'bin/koklam.mjs',
  'lib/args.mjs',
  'lib/paths.mjs',
  'lib/api.mjs',
  'lib/agent/agent-auth.mjs',
  'lib/agent/agent-session.mjs',
  'lib/agent/commands.mjs',
  'lib/agent/qrcode.mjs',
  'lib/agent/resources.mjs',
  'lib/agent/store-resolver.mjs',
  'lib/agent/upgrade.mjs',
  'lib/agent/whitelists.mjs',
];
/** 进入 src/、参与打包的目录；doubao-plugin/ 是给用户下载侧载的，单独放到仓库根。 */
const DIRS = ['skills/koklam'];
const ROOT_DIRS = ['doubao-plugin'];

/** 只属于运维入口的东西：出现在公开包里即视为同步边界被破坏。 */
const FORBIDDEN = [
  ['BETA_API_BASE_URL', '运维默认云端地址常量'],
  ['DEFAULT_CLIENT_ID', '运维客户端 clientId'],
  ['103.236.88.53', '云端地址字面量（程序不内置默认地址）'],
  ['MINIAPPS_ROOT', '小程序仓库路径'],
  ['resolveSessionFile', '运维会话文件'],
  ['../semantic.mjs', '运维快照命令模块'],
  ['../config.mjs', '运维配置模块'],
  ['../resources.mjs', '运维资源注册表'],
  ['../session.mjs', '运维登录会话'],
];

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function listFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name;
    return entry.isDirectory() ? listFiles(path.join(dir, entry.name), `${relative}/`) : [relative];
  });
}

const sourcePkg = readJson(path.join(sourceRoot, 'package.json'));
const targetPkg = readJson(path.join(repoRoot, 'packages', 'main', 'package.json'));
if (!sourcePkg) fail(`读不到私有仓库 package.json：${sourceRoot}`);
if (!targetPkg?.name || !targetPkg?.version) fail(`读不到公开主包 packages/main/package.json：${repoRoot}`);
const plugin = readJson(path.join(sourceRoot, 'doubao-plugin', 'plugin.json'));
const versions = { '私有仓库 koklam-cli': sourcePkg.version, [`公开包 ${targetPkg.name}`]: targetPkg.version, '豆包插件 plugin.json': plugin?.version };
if (new Set(Object.values(versions)).size !== 1) {
  fail(`版本不一致，先在私有仓库升版本再同步：${JSON.stringify(versions)}`);
}

for (const relative of FILES) {
  if (!fs.existsSync(path.join(sourceRoot, relative))) fail(`私有仓库缺少 ${relative}`);
}
for (const relative of [...DIRS, ...ROOT_DIRS]) {
  if (!fs.existsSync(path.join(sourceRoot, relative))) fail(`私有仓库缺少目录 ${relative}`);
}

fs.rmSync(srcRoot, { recursive: true, force: true });
fs.mkdirSync(srcRoot, { recursive: true });
fs.writeFileSync(path.join(srcRoot, 'package.json'), `${JSON.stringify({ name: targetPkg.name, version: targetPkg.version, private: true }, null, 2)}\n`);
for (const relative of FILES) {
  const target = path.join(srcRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(sourceRoot, relative), target);
}
for (const relative of DIRS) {
  const target = path.join(srcRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.join(sourceRoot, relative), target, { recursive: true });
}

// 边界校验一：同步进来的每个源文件都不得含运维侧常量。
const synced = listFiles(srcRoot).filter((file) => file.endsWith('.mjs'));
const problems = [];
for (const file of synced) {
  const code = fs.readFileSync(path.join(srcRoot, file), 'utf8');
  for (const [token, label] of FORBIDDEN) {
    if (code.includes(token)) problems.push(`${file} 含${label}：${token}`);
  }
}
// 边界校验二：相对 import / 动态 import / new URL 的目标必须落在 src/ 内，保证打包时不会去找清单外的文件。
const specifierPatterns = [/\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g, /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]/g, /\bnew URL\(\s*['"](\.{1,2}\/[^'"]+)['"]/g];
for (const file of synced) {
  const code = fs.readFileSync(path.join(srcRoot, file), 'utf8');
  for (const pattern of specifierPatterns) {
    for (const match of code.matchAll(pattern)) {
      const target = path.resolve(srcRoot, path.dirname(file), match[1]);
      if (!target.startsWith(srcRoot + path.sep) || !fs.existsSync(target)) {
        problems.push(`${file} 引用了同步清单之外的路径：${match[1]}`);
      }
    }
  }
}
if (problems.length) {
  fail(`同步边界校验失败：\n${problems.join('\n')}`);
}

const skillRoot = path.join(srcRoot, 'skills', 'koklam');
const pluginSkillRoot = path.join(sourceRoot, 'doubao-plugin', 'skills', 'koklam');
const skillFiles = listFiles(skillRoot).sort();
const pluginSkillFiles = listFiles(pluginSkillRoot).sort();
if (skillFiles.join('\n') !== pluginSkillFiles.join('\n') || skillFiles.some((file) => !fs.readFileSync(path.join(skillRoot, file)).equals(fs.readFileSync(path.join(pluginSkillRoot, file))))) {
  fail('skills/koklam 与 doubao-plugin/skills/koklam 不一致，先在私有仓库对齐');
}

for (const relative of ROOT_DIRS) {
  const target = path.join(repoRoot, relative);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(sourceRoot, relative), target, { recursive: true });
}
console.log(`✓ 已同步 ${FILES.length} 个文件与 ${DIRS.length} 个目录到 src/、${ROOT_DIRS.length} 个目录到仓库根（版本 ${targetPkg.version}），边界校验通过`);
