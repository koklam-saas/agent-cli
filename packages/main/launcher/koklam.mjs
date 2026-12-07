#!/usr/bin/env node
// @koklam/agent-cli 的 npm 入口：按当前平台转发到随包安装的单文件二进制。
// 不使用 postinstall。平台二进制包以 optionalDependencies 声明（带 os/cpu 限制），由 npm 在安装时
// 自动挑选，这里在运行时定位。启动器本身必须兼容旧 Node：只用 Node 18 已有的语法与 API。
import { spawnSync } from 'node:child_process';
import { existsSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORM_PACKAGES = {
  'darwin-arm64': '@koklam/agent-cli-darwin-arm64',
  'darwin-x64': '@koklam/agent-cli-darwin-x64',
  'linux-arm64': '@koklam/agent-cli-linux-arm64',
  'linux-x64': '@koklam/agent-cli-linux-x64',
  'win32-x64': '@koklam/agent-cli-win32-x64',
};

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const platformKey = `${process.platform}-${process.arch}`;
const packageName = PLATFORM_PACKAGES[platformKey];
if (!packageName) {
  fail(
    `koklam 暂不支持 ${platformKey}。目前提供 macOS（Apple 芯片 / Intel）、Linux（x64 / arm64）与 Windows（x64）版本。`,
  );
}

const require = createRequire(import.meta.url);
let manifest;
try {
  manifest = require.resolve(`${packageName}/package.json`);
} catch {
  fail(
    `没有安装当前平台的程序包 ${packageName}。请重新安装：npm install -g @koklam/agent-cli（不要加 --omit=optional / --no-optional）。`,
  );
}

const binary = path.join(path.dirname(manifest), 'bin', process.platform === 'win32' ? 'koklam.exe' : 'koklam');
if (!existsSync(binary)) {
  fail(`程序包不完整，找不到 ${binary}。请重新安装：npm install -g @koklam/agent-cli`);
}

// 平台包不是 npm 的 bin 字段，个别安装方式会丢失可执行位；补上再启动，避免 EACCES。
if (process.platform !== 'win32') {
  try {
    chmodSync(binary, 0o755);
  } catch {
    // 只读安装目录下保留原权限，交给 spawn 报错。
  }
}

const result = spawnSync(binary, process.argv.slice(2), { stdio: 'inherit', env: process.env });
if (result.error) {
  fail(`无法启动 koklam：${result.error.message}`);
}
// 子进程被信号终止时以同一信号退出，保证 Ctrl+C 等行为的退出状态与直接运行一致。
if (result.signal) {
  process.kill(process.pid, result.signal);
}
process.exitCode = result.status === null ? 1 : result.status;
