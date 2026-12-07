#!/usr/bin/env node
// 构建 Node SEA 单文件二进制（商户版打包形态）。产出 dist/<platform>-<arch>/koklam[.exe]。
// 流程：esbuild 把 src/bin/koklam.mjs 打成 CommonJS 单文件 → 生成 SEA blob（内嵌 Skill 资产）
//     → 复制当前 Node 可执行文件并注入 → macOS 去签名 / 重签 → 运行 --version 冒烟。
// 以下均为实测结论，改动前请先读 README「构建说明」：
//   · SEA 主脚本在 Node 内固定按 CommonJS 加载：不能用 ESM 输出、不能有顶层 await，主脚本的 require() 只认内置模块。
//   · macOS 上 postject 必须带 --macho-segment-name NODE_SEA：Node 只在该段找 blob，找不到时不判空直接解引用，
//     表现为启动即 SIGSEGV。
//   · blob 与被注入的必须是同一份 Node：两者都取自 process.execPath，并要求其版本等于 .node-version。
// 用法：npm run build（先 npm run sync 把商户命令子集同步到 src/）
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PLATFORMS, binaryName, readJson, readMainPackage } from './platforms.mjs';

const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const SKILL_ASSET_KEY = 'koklam-skill.json';

const require = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const srcRoot = path.join(repoRoot, 'src');
const platformKey = `${process.platform}-${process.arch}`;
const platform = PLATFORMS.find((item) => item.key === platformKey);
const workDir = path.join(repoRoot, 'dist', '.build', platformKey);
const outDir = path.join(repoRoot, 'dist', platformKey);
const executableName = binaryName(platform?.os);
const executable = path.join(outDir, executableName);

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

/** 运行外部命令并透传输出；返回是否成功，okToFail 用于「本来就可能没签名」这类步骤。 */
function run(command, args, { okToFail = false } = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) fail(`无法执行 ${path.basename(command)}：${result.error.message}`);
  if (result.status !== 0) {
    if (okToFail) return false;
    fail(`${path.basename(command)} ${args.at(0)} 失败（退出码 ${result.status}）`);
  }
  return true;
}

/** 递归收集目录下的文件：相对路径 → UTF-8 文本。 */
function collectTextFiles(dir, prefix = '') {
  const files = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, collectTextFiles(path.join(dir, entry.name), relative));
    else if (entry.isFile()) files[relative] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
  }
  return files;
}

if (!platform) fail(`当前平台 ${platformKey} 不在支持清单内，无法产出可发布的二进制。`);
const expectedNode = fs.readFileSync(path.join(repoRoot, '.node-version'), 'utf8').trim();
if (process.versions.node !== expectedNode && process.env.KOKLAM_SEA_ALLOW_NODE_MISMATCH !== '1') {
  fail(
    `构建必须用 .node-version 指定的 Node ${expectedNode}（当前 ${process.versions.node}）。`
    + '五个平台的二进制要内嵌同一版本的 Node；确有实验需要可设 KOKLAM_SEA_ALLOW_NODE_MISMATCH=1。',
  );
}

const missing = ['bin/koklam.mjs', 'package.json', 'skills/koklam/SKILL.md']
  .filter((relative) => !fs.existsSync(path.join(srcRoot, relative)));
if (missing.length) fail(`src/ 缺少 ${missing.join('、')}：先执行 npm run sync 同步商户命令子集。`);

const mainPackage = readMainPackage(repoRoot);
const sourceVersion = readJson(path.join(srcRoot, 'package.json'))?.version;
if (sourceVersion !== mainPackage.version) {
  fail(`src/package.json 版本（${sourceVersion}）与 packages/main（${mainPackage.version}）不一致：先执行 npm run sync，或更新版本号。`);
}

fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. 打包为 CommonJS 单文件。import.meta 在 CJS 输出下为空属预期：SEA 内不会走依赖它的磁盘回退分支。
const bundle = path.join(workDir, 'koklam.cjs');
console.log(`▸ 打包 src/bin/koklam.mjs（CommonJS）`);
await build({
  absWorkingDir: repoRoot,
  entryPoints: [path.join('src', 'bin', 'koklam.mjs')],
  outfile: path.relative(repoRoot, bundle),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  logLevel: 'warning',
});
// SEA 不经过 CommonJS 加载器的 shebang 剥离，这里直接去掉首行，避免依赖解释器对 #! 的容忍。
const bundleSource = fs.readFileSync(bundle, 'utf8').replace(/^#![^\n]*\n/, '');
fs.writeFileSync(bundle, bundleSource);

// 2. Skill 资产 + SEA blob
const asset = path.join(workDir, SKILL_ASSET_KEY);
const skillFiles = collectTextFiles(path.join(srcRoot, 'skills', 'koklam'));
fs.writeFileSync(asset, JSON.stringify(skillFiles));
const blob = path.join(workDir, 'sea-prep.blob');
const seaConfig = path.join(workDir, 'sea-config.json');
fs.writeFileSync(seaConfig, `${JSON.stringify({
  main: bundle,
  output: blob,
  disableExperimentalSEAWarning: true,
  assets: { [SKILL_ASSET_KEY]: asset },
}, null, 2)}\n`);
console.log(`▸ 生成 SEA blob（内嵌 Skill ${Object.keys(skillFiles).length} 个文件）`);
run(process.execPath, ['--experimental-sea-config', seaConfig]);

// 3. 复制 Node 并注入
const isDarwin = platform.os === 'darwin';
fs.rmSync(executable, { force: true });
fs.copyFileSync(fs.realpathSync(process.execPath), executable);
fs.chmodSync(executable, 0o755);
if (isDarwin) run('codesign', ['--remove-signature', executable], { okToFail: true });
console.log(`▸ 注入 ${path.relative(repoRoot, executable)}`);
run(process.execPath, [
  require.resolve('postject/dist/cli.js'),
  executable,
  'NODE_SEA_BLOB',
  blob,
  '--sentinel-fuse',
  SENTINEL_FUSE,
  ...(isDarwin ? ['--macho-segment-name', 'NODE_SEA'] : []),
]);
// 注入会破坏原签名；Apple 芯片上未签名的可执行文件无法运行，这里做 ad-hoc 重签。
if (isDarwin) run('codesign', ['--sign', '-', executable]);

// 4. 冒烟：SEA 版本必须能启动、输出版本号，且 stderr 干净（出现 ExperimentalWarning 说明配置没生效）。
const smoke = spawnSync(executable, ['--version'], { encoding: 'utf8' });
if (smoke.status !== 0 || smoke.stdout.trim() !== mainPackage.version || smoke.stderr !== '') {
  fail(
    `冒烟失败：koklam --version 退出码 ${smoke.status}，stdout=${JSON.stringify(smoke.stdout.trim().slice(0, 200))}，`
    + `stderr=${JSON.stringify(smoke.stderr.trim().slice(0, 200))}`,
  );
}

const size = fs.statSync(executable).size;
console.log(`✓ ${path.relative(repoRoot, executable)}  ${(size / 1024 / 1024).toFixed(1)} MB  Node ${process.versions.node}  --version ${smoke.stdout.trim()}`);
