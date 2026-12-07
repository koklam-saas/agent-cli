#!/usr/bin/env node
// 从 dist/ 生成 6 个 npm 包：5 个平台二进制包 + 主包 @koklam/agent-cli。只产出 tarball，不发布。
// 发布顺序必须是「先 5 个平台包、后主包」：主包用 optionalDependencies 引用平台包，后者不存在时装不出可用的 koklam。
// 清单里的 publishConfig（公网 npmjs、public）并不足以保证发到 npmjs：npm 选 registry 时「@scope:registry」优先于
// 「registry」，而内部开发机的 ~/.npmrc 把 @koklam 指向了云效私有库。发布必须显式带
// --@koklam:registry=https://registry.npmjs.org/（下面打印的命令已带），否则会把包发到私有库。
// 用法：npm run pack:npm → dist/npm/*.tgz
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, assertPlatformDependencies, binaryName, platformPackageName, readMainPackage } from './platforms.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const distRoot = path.join(repoRoot, 'dist');
const stagingRoot = path.join(distRoot, '.npm');
const outputDir = path.join(distRoot, 'npm');
const mainPackage = readMainPackage(repoRoot);
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
/** 发布参数固定指向 npmjs：覆盖内部开发机 ~/.npmrc 里把 @koklam 映射到私有库的配置。 */
const NPM_PUBLISH_FLAGS = '--@koklam:registry=https://registry.npmjs.org/';

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function copy(source, target, mode) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  fs.chmodSync(target, mode);
}

/** 在暂存目录执行 npm pack，返回 tarball 信息；平台包额外确认二进制在包内保留可执行位。 */
function pack(stagingDir, { expectBinary = false } = {}) {
  const result = spawnSync(npmCommand, ['pack', '--json', '--pack-destination', outputDir], {
    cwd: stagingDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) fail(`npm pack 失败（${stagingDir}）：${(result.stderr || '').trim().slice(0, 500)}`);
  const [packed] = JSON.parse(result.stdout);
  if (!expectBinary) return { name: packed.filename, unpackedSize: packed.unpackedSize };
  const tarball = path.join(outputDir, packed.filename);
  // npm 的 bin 字段会自动补可执行位，平台包的二进制不在 bin 字段里，必须确认 tarball 内保留了 0755。
  const listing = spawnSync('tar', ['-tvf', tarball], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const executableEntry = (listing.stdout ?? '').split('\n').find((line) => /\spackage\/bin\/koklam(\.exe)?$/.test(line));
  if (executableEntry === undefined || !/^-rwx/.test(executableEntry)) {
    fail(`${packed.filename} 里的二进制没有可执行位（${executableEntry ?? '未找到'}）`);
  }
  return { name: packed.filename, unpackedSize: packed.unpackedSize };
}

try {
  assertPlatformDependencies(mainPackage);
} catch (err) {
  fail(err.message);
}

const missing = PLATFORMS
  .filter((item) => !fs.existsSync(path.join(distRoot, item.key, binaryName(item.os))))
  .map((item) => `dist/${item.key}/${binaryName(item.os)}`);
if (missing.length) fail(`缺少平台二进制：${missing.join('、')}。每个平台都要先用对应机器执行 npm run build。`);

fs.rmSync(stagingRoot, { recursive: true, force: true });
fs.rmSync(outputDir, { recursive: true, force: true });
fs.mkdirSync(outputDir, { recursive: true });

const template = fs.readFileSync(path.join(repoRoot, 'packages', 'platform', 'package.template.json'), 'utf8');
const tarballs = [];
for (const item of PLATFORMS) {
  const name = platformPackageName(item.key);
  const stagingDir = path.join(stagingRoot, name);
  copy(path.join(distRoot, item.key, binaryName(item.os)), path.join(stagingDir, 'bin', binaryName(item.os)), 0o755);
  const manifest = template
    .replaceAll('{{NAME}}', name)
    .replaceAll('{{VERSION}}', mainPackage.version)
    .replaceAll('{{OS}}', item.os)
    .replaceAll('{{CPU}}', item.arch)
    .replaceAll(
      '{{DESCRIPTION}}',
      `Koklam 商户 AI 助手 CLI 的${item.label}单文件二进制；由 @koklam/agent-cli 按平台自动引入，无需单独安装`,
    );
  fs.writeFileSync(path.join(stagingDir, 'package.json'), manifest);
  const packed = pack(stagingDir, { expectBinary: true });
  tarballs.push(packed.name);
  console.log(`▸ ${packed.name}  未打包 ${(packed.unpackedSize / 1024 / 1024).toFixed(1)} MB`);
}

const mainStagingDir = path.join(stagingRoot, mainPackage.name);
copy(path.join(repoRoot, 'packages', 'main', 'package.json'), path.join(mainStagingDir, 'package.json'), 0o644);
copy(path.join(repoRoot, 'README.md'), path.join(mainStagingDir, 'README.md'), 0o644);
const launcherDir = path.join(repoRoot, 'packages', 'main', 'launcher');
for (const entry of fs.readdirSync(launcherDir)) {
  copy(path.join(launcherDir, entry), path.join(mainStagingDir, 'launcher', entry), 0o755);
}
const main = pack(mainStagingDir);
tarballs.push(main.name);
console.log(`▸ ${main.name}`);

const sums = tarballs
  .map((name) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(outputDir, name))).digest('hex')}  ${name}`)
  .join('\n');
fs.writeFileSync(path.join(outputDir, `SHA256SUMS-npm-${mainPackage.version}`), `${sums}\n`);

console.log('✓ 已生成，发布顺序如下（先平台包、后主包）：');
for (const name of tarballs) {
  console.log(`    npm publish ${path.relative(repoRoot, path.join(outputDir, name))} ${NPM_PUBLISH_FLAGS}`);
}
