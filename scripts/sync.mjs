#!/usr/bin/env node
// 从上游源码仓库同步商户命令子集到本仓库：bin/、lib/、skills/ 与 doubao-plugin/。
// 本仓库没有构建步骤，同步进来的源码就是 npm 包里的内容。
// 用法：
//   node scripts/sync.mjs [上游仓库路径，默认 ../koklam-cli]
//   node scripts/sync.mjs --check   仅校验本仓库公开内容（不执行同步）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const checkOnly = process.argv.includes('--check');
const sourceArg = process.argv.slice(2).find((arg) => !arg.startsWith('-'));
const sourceRoot = path.resolve(sourceArg ?? path.resolve(repoRoot, '..', 'koklam-cli'));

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

/** 禁止出现在公开包源码、文档、Skill 与插件中的标记。 */
const FORBIDDEN = [
  ['BETA_API_BASE_URL', '默认云端地址常量'],
  ['DEFAULT_CLIENT_ID', '内部客户端 clientId'],
  ['MINIAPPS_ROOT', '内部路径常量'],
  ['resolveSessionFile', '内部会话文件'],
  ['../semantic.mjs', '内部命令模块'],
  ['../config.mjs', '内部配置模块'],
  ['../resources.mjs', '内部资源注册表'],
  ['../session.mjs', '内部登录会话'],
];
/** 公开文本不得出现任何裸 IPv4 地址字面量（示例统一使用域名占位符）。 */
const IPV4_PATTERN = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;

function checkTextContent(fileLabel, text, problems) {
  for (const [token, label] of FORBIDDEN) {
    if (text.includes(token)) problems.push(`${fileLabel} 含${label}：${token}`);
  }
  const ips = [...new Set(text.match(IPV4_PATTERN) ?? [])];
  for (const ip of ips) {
    problems.push(`${fileLabel} 含裸 IPv4 地址字面量：${ip}`);
  }
}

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

function checkPublicRepo() {
  const problems = [];
  const publicTexts = [
    'README.md',
    ...FILES.filter((file) => file.endsWith('.mjs')),
    ...listFiles(path.join(repoRoot, SKILL_DIR)).map((file) => `${SKILL_DIR}/${file}`),
    ...ROOT_DIRS.flatMap((dir) => listFiles(path.join(repoRoot, dir)).map((file) => `${dir}/${file}`)),
  ];
  for (const file of publicTexts) {
    const fullPath = path.join(repoRoot, file);
    if (!fs.existsSync(fullPath)) {
      problems.push(`缺少公开文件：${file}`);
      continue;
    }
    checkTextContent(file, fs.readFileSync(fullPath, 'utf8'), problems);
  }
  const pluginSkillRoot = path.join(repoRoot, 'doubao-plugin', 'skills', 'koklam');
  const skillFiles = listFiles(path.join(repoRoot, SKILL_DIR)).sort();
  const pluginSkillFiles = listFiles(pluginSkillRoot).sort();
  const skillMismatch = skillFiles.join('\n') !== pluginSkillFiles.join('\n')
    || skillFiles.some((file) => !fs.readFileSync(path.join(repoRoot, SKILL_DIR, file)).equals(fs.readFileSync(path.join(pluginSkillRoot, file))));
  if (skillMismatch) problems.push('skills/koklam 与 doubao-plugin/skills/koklam 不一致');
  if (problems.length) fail(`公开内容校验失败：\n${problems.join('\n')}`);
  console.log(`✓ 公开内容校验通过（${publicTexts.length} 个文件，版本 ${targetPkg.version}）`);
}

if (checkOnly) {
  checkPublicRepo();
  process.exit(0);
}

const sourcePkg = readJson(path.join(sourceRoot, 'package.json'));
if (!sourcePkg) fail(`读不到上游仓库 package.json：${sourceRoot}`);
const plugin = readJson(path.join(sourceRoot, 'doubao-plugin', 'plugin.json'));
const versions = {
  '上游仓库': sourcePkg.version,
  '公开包 @koklam/agent-cli': targetPkg.version,
  '豆包插件 plugin.json': plugin?.version,
};
if (new Set(Object.values(versions)).size !== 1) {
  fail(`版本不一致，先统一版本号再同步：${JSON.stringify(versions)}`);
}
const problems = [];
for (const relative of [...FILES, SKILL_DIR, ...ROOT_DIRS]) {
  if (!fs.existsSync(path.join(sourceRoot, relative))) problems.push(`上游仓库缺少 ${relative}`);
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
// 校验二：随包分发的全部文本（源码、Skill、豆包插件）与公开 README 都不得含禁止标记或裸 IPv4 地址。
const texts = [
  ...scripts,
  ...listFiles(path.join(sourceRoot, SKILL_DIR)).map((file) => `${SKILL_DIR}/${file}`),
  ...ROOT_DIRS.flatMap((dir) => listFiles(path.join(sourceRoot, dir)).map((file) => `${dir}/${file}`)),
];
for (const file of texts) {
  checkTextContent(file, fs.readFileSync(path.join(sourceRoot, file), 'utf8'), problems);
}
checkTextContent('README.md', fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8'), problems);
// 校验三：两份 Skill 逐字节一致。
const pluginSkillRoot = path.join(sourceRoot, 'doubao-plugin', 'skills', 'koklam');
const skillFiles = listFiles(path.join(sourceRoot, SKILL_DIR)).sort();
const pluginSkillFiles = listFiles(pluginSkillRoot).sort();
const skillMismatch = skillFiles.join('\n') !== pluginSkillFiles.join('\n')
  || skillFiles.some((file) => !fs.readFileSync(path.join(sourceRoot, SKILL_DIR, file)).equals(fs.readFileSync(path.join(pluginSkillRoot, file))));
if (skillMismatch) problems.push('skills/koklam 与 doubao-plugin/skills/koklam 不一致，先在上游仓库对齐');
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
