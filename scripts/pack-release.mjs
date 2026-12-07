#!/usr/bin/env node
// 把五个平台的二进制打成 GitHub Release 资产：koklam-<版本>-<platform>-<arch>.tar.gz 与 SHA256SUMS-<版本>。
// 归档内只有可执行文件本身（koklam / koklam.exe），供 install.sh / install.ps1 校验后安装。
// 用法：npm run pack:release（发布任务在 Linux x64 上执行；本机也可执行，用于自检）
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PLATFORMS, binaryName, readMainPackage } from './platforms.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const distRoot = path.join(repoRoot, 'dist');
const releaseDir = path.join(distRoot, 'release');
const version = readMainPackage(repoRoot).version;
const archiveName = (key) => `koklam-${version}-${key}.tar.gz`;

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const inputs = PLATFORMS.map((item) => ({ ...item, file: path.join(distRoot, item.key, binaryName(item.os)) }));
const missing = inputs.filter((item) => !fs.existsSync(item.file)).map((item) => `dist/${item.key}/${binaryName(item.os)}`);
if (missing.length) fail(`缺少平台二进制：${missing.join('、')}。每个平台都要先用对应机器执行 npm run build。`);

const isGnuTar = /GNU tar/i.test(spawnSync('tar', ['--version'], { encoding: 'utf8' }).stdout ?? '');
const reproducibleFlags = isGnuTar ? ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@0'] : [];

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

const checksums = [];
for (const item of inputs) {
  // tar 负责归档格式，gzip 在 Node 里做：各平台压缩结果一致，且不依赖机器上的 gzip 版本。
  const tarred = spawnSync('tar', ['-cf', '-', ...reproducibleFlags, '-C', path.dirname(item.file), binaryName(item.os)], {
    maxBuffer: 1024 ** 3,
  });
  if (tarred.status !== 0) fail(`tar 归档 ${item.key} 失败：${tarred.stderr?.toString().trim()}`);
  const archive = zlib.gzipSync(tarred.stdout, { level: 9 });
  const name = archiveName(item.key);
  fs.writeFileSync(path.join(releaseDir, name), archive);
  const sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  checksums.push(`${sha256}  ${name}`);
  console.log(`▸ ${name}  ${(archive.length / 1024 / 1024).toFixed(1)} MB  ${sha256}`);
}

const sumsName = `SHA256SUMS-${version}`;
fs.writeFileSync(path.join(releaseDir, sumsName), `${checksums.join('\n')}\n`);
console.log(`✓ ${path.relative(repoRoot, releaseDir)}/ 下 ${inputs.length} 个归档与 ${sumsName}`);
