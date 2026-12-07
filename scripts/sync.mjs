#!/usr/bin/env node
// 从内部私有仓库同步「商户命令子集」到本仓库：bin/、lib/、skills/ 与 doubao-plugin/。
// 本仓库没有构建步骤，同步进来的源码就是 npm 包里的内容。
// 用法：node scripts/sync.mjs [私有仓库路径，默认 ~/Documents/project/koklam-cli]
// 动本仓库之前先在源头上校验：① 三处版本一致；② 模块的相对引用必须全部落在同步清单内；
// ③ 源码、Skill 与豆包插件的文本里不得出现内部运维侧常量；④ 两份 Skill 逐字节一致。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const sourceRoot = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Documents', 'project', 'koklam-cli'));

/** 进入 npm 包的文件；清单之外的相对 import 会让校验失败。 */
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
/** 同步时整体重建的目录：私有仓库里删掉的模块不会留在包里。 */
const REBUILT_DIRS = ['bin', 'lib', 'skills'];
const SKILL_DIR = 'skills/koklam';
/** 给用户下载侧载的豆包插件，放在仓库根，不进 npm 包。 */
const ROOT_DIRS = ['doubao-plugin'];

/** 只属于内部运维入口的东西：出现在公开包里即视为同步边界被破坏。 */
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

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function listFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix + entry.name;
    return entry.isDirectory() ? listFiles(path.join(dir, entry.name), `${relative}/`) : [relative];
  });
}

const targetPkg = readJson(path.join(repoRoot, 'package.json'));
// 防止在错误的目录里执行时清空别人的 bin/、lib/、skills/。
if (targetPkg?.name !== '@koklam/agent-cli') fail(`当前目录不是 @koklam/agent-cli 的检出：${repoRoot}`);
const sourcePkg = readJson(path.join(sourceRoot, 'package.json'));
if (!sourcePkg) fail(`读不到私有仓库 package.json：${sourceRoot}`);
const plugin = readJson(path.join(sourceRoot, 'doubao-plugin', 'plugin.json'));
const versions = {
  '私有仓库 koklam-cli': sourcePkg.version,
  '公开包 @koklam/agent-cli': targetPkg.version,
  '豆包插件 plugin.json': plugin?.version,
};
if (new Set(Object.values(versions)).size !== 1) {
  fail(`版本不一致，先统一版本号再同步：${JSON.stringify(versions)}`);
}
const problems = [];
for (const relative of [...FILES, SKILL_DIR, ...ROOT_DIRS]) {
  if (!fs.existsSync(path.join(sourceRoot, relative))) problems.push(`私有仓库缺少 ${relative}`);
}
if (problems.length) fail(`同步边界校验失败（未改动本仓库）：\n${problems.join('\n')}`);

const scripts = FILES.filter((file) => file.endsWith('.mjs'));
// 校验一：相对 import / 动态 import / new URL 的目标必须存在，且模块只能来自同步清单。
const specifierPatterns = [/\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g, /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]/g, /\bnew URL\(\s*['"](\.{1,2}\/[^'"]+)['"]/g];
for (const file of scripts) {
  const code = fs.readFileSync(path.join(sourceRoot, file), 'utf8');
  for (const pattern of specifierPatterns) {
    for (const match of code.matchAll(pattern)) {
      const target = path.resolve(sourceRoot, path.dirname(file), match[1]);
      if (!fs.existsSync(target)) {
        problems.push(`${file} 引用了不存在的路径：${match[1]}`);
      } else if (/\.[cm]?js$/.test(target)) {
        const normalized = path.relative(sourceRoot, target).split(path.sep).join('/');
        if (!FILES.includes(normalized)) problems.push(`${file} 引用了同步清单之外的模块：${match[1]}`);
      }
    }
  }
}
// 校验二：随包分发的全部文本（源码、Skill、豆包插件）都不得含运维侧常量。
const texts = [
  ...scripts,
  ...listFiles(path.join(sourceRoot, SKILL_DIR)).map((file) => `${SKILL_DIR}/${file}`),
  ...ROOT_DIRS.flatMap((dir) => listFiles(path.join(sourceRoot, dir)).map((file) => `${dir}/${file}`)),
];
for (const file of texts) {
  const text = fs.readFileSync(path.join(sourceRoot, file), 'utf8');
  for (const [token, label] of FORBIDDEN) {
    if (text.includes(token)) problems.push(`${file} 含${label}：${token}`);
  }
}
// 校验三：两份 Skill 逐字节一致。
const pluginSkillRoot = path.join(sourceRoot, 'doubao-plugin', 'skills', 'koklam');
const skillFiles = listFiles(path.join(sourceRoot, SKILL_DIR)).sort();
const pluginSkillFiles = listFiles(pluginSkillRoot).sort();
const skillMismatch = skillFiles.join('\n') !== pluginSkillFiles.join('\n')
  || skillFiles.some((file) => !fs.readFileSync(path.join(sourceRoot, SKILL_DIR, file)).equals(fs.readFileSync(path.join(pluginSkillRoot, file))));
if (skillMismatch) problems.push('skills/koklam 与 doubao-plugin/skills/koklam 不一致，先在私有仓库对齐');
if (problems.length) fail(`同步边界校验失败（未改动本仓库）：\n${problems.join('\n')}`);

for (const dir of REBUILT_DIRS) {
  fs.rmSync(path.join(repoRoot, dir), { recursive: true, force: true });
}
for (const relative of FILES) {
  const target = path.join(repoRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(sourceRoot, relative), target);
}
fs.cpSync(path.join(sourceRoot, SKILL_DIR), path.join(repoRoot, SKILL_DIR), { recursive: true });
for (const relative of ROOT_DIRS) {
  const target = path.join(repoRoot, relative);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(sourceRoot, relative), target, { recursive: true });
}
console.log(`✓ 已同步 ${FILES.length} 个文件、${SKILL_DIR} 与 ${ROOT_DIRS.join('、')}（版本 ${targetPkg.version}），边界校验通过`);
