#!/bin/sh
# Koklam 商户 AI 助手 CLI 安装脚本（macOS / Linux，无需 Node.js）。
# 用法：curl -fsSL https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.sh | sh
# 从 GitHub Releases 下载当前平台的程序，核对 SHA256SUMS 通过后才解压、安装并运行。
# 可选环境变量：
#   KOKLAM_CLI_VERSION            安装指定版本（如 0.2.0），默认取最新发行版
#   KOKLAM_INSTALL_DIR            安装目录，默认 ~/.local/bin
#   KOKLAM_INSTALL_OVERWRITE=1    目标位置已是符号链接（例如另一个同名的 koklam 命令）时允许替换
# 写法约束：macOS 自带的 /bin/sh 是 bash 3.2，在 UTF-8 locale 下会把 `$var` 后面紧跟的中文字节吞进变量名，
# 在 set -u 下直接报 unbound variable。变量后面紧跟中文时一律写 ${var}。
set -eu

REPO="koklam-saas/agent-cli"
API_BASE_URL="http://103.236.88.53:35590"

fail() {
  printf '✗ %s\n' "$*" >&2
  exit 1
}

for tool in curl tar grep; do
  command -v "$tool" >/dev/null 2>&1 || fail "缺少 ${tool}，请先安装后重试"
done

case "$(uname -s)" in
  Darwin) platform=darwin ;;
  Linux) platform=linux ;;
  *) fail "不支持的操作系统：$(uname -s)。Windows 请在 PowerShell 里运行 install.ps1。" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "不支持的 CPU 架构：$(uname -m)" ;;
esac
key="${platform}-${arch}"

if [ -z "${KOKLAM_CLI_VERSION:-}" ]; then
  # releases/latest 会 302 到 /releases/tag/v<版本>，取重定向后的地址即可，不占 GitHub API 的匿名配额。
  latest=$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest") \
    || fail "无法获取最新版本号。可指定版本重试：KOKLAM_CLI_VERSION=<版本> 并重新运行本脚本"
  version=$(printf '%s\n' "$latest" | sed -n 's#.*/tag/v\{0,1\}\([0-9][0-9A-Za-z.-]*\)$#\1#p')
  [ -n "$version" ] || fail "无法从 ${latest} 识别版本号。可用 KOKLAM_CLI_VERSION=<版本> 指定"
else
  # 接受 0.2.0 或 v0.2.0；版本号会拼进下载地址，字符集必须收紧。
  version=$(printf '%s\n' "$KOKLAM_CLI_VERSION" | sed 's/^[vV]//')
fi
# 校验用 grep 而不用 case：bash 3.2 与 dash 的 case 在「方括号 + *」回溯时会误判（实测 0.2.0/../../x 被判合法）。
printf '%s\n' "$version" | LC_ALL=C grep -Eq '^[0-9][0-9A-Za-z.-]*$' || fail "版本号格式不正确：${version}（应形如 0.2.0）"

base="https://github.com/${REPO}/releases/download/v${version}"
archive="koklam-${version}-${key}.tar.gz"
sums="SHA256SUMS-${version}"
work=$(mktemp -d)
cleanup() {
  chmod -R u+w "$work" 2>/dev/null || true
  rm -r "$work" 2>/dev/null || true
}
trap cleanup EXIT

printf '▸ 下载 koklam %s（%s）\n' "$version" "$key"
curl -fL --retry 3 -o "$work/$sums" "$base/$sums" || fail "下载 $sums 失败：请确认版本 ${version} 已发布"
curl -fL --retry 3 -o "$work/$archive" "$base/$archive" || fail "下载 $archive 失败"

# 校验在解压与运行之前完成：清单与归档都必须来自同一发行版，且摘要逐字相等。
expected=$(awk -v file="$archive" '$2 == file { print $1 }' "$work/$sums")
[ "${#expected}" -eq 64 ] || fail "$sums 里没有 $archive 的摘要，停止安装"
case "$expected" in
  *[!0-9a-f]*) fail "$sums 的摘要格式不正确，停止安装" ;;
esac
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$work/$archive" | awk '{ print $1 }')
else
  actual=$(shasum -a 256 "$work/$archive" | awk '{ print $1 }')
fi
[ "$actual" = "$expected" ] || fail "校验失败：期望 ${expected}，实际 ${actual}。文件可能损坏或被篡改，停止安装"
printf '✓ SHA-256 校验通过\n'

tar -xzf "$work/$archive" -C "$work" || fail "解压失败"
[ -f "$work/koklam" ] || fail "压缩包里没有 koklam 程序，停止安装"

install_dir="${KOKLAM_INSTALL_DIR:-$HOME/.local/bin}"
target="$install_dir/koklam"
if [ -L "$target" ] && [ "${KOKLAM_INSTALL_OVERWRITE:-}" != "1" ]; then
  fail "$target 是符号链接，指向另一个 koklam 命令。确认要替换请设置 KOKLAM_INSTALL_OVERWRITE=1 后重试，或用 KOKLAM_INSTALL_DIR=<目录> 装到别处"
fi
mkdir -p "$install_dir"
# 正在运行的旧版本不能被原地覆盖，先写同目录临时文件再替换。
cp "$work/koklam" "$target.new" && chmod 755 "$target.new" && mv -f "$target.new" "$target" || fail "写入 $target 失败"
if [ "$platform" = darwin ] && xattr -p com.apple.quarantine "$target" >/dev/null 2>&1; then
  xattr -d com.apple.quarantine "$target"
fi

"$target" --version >/dev/null 2>&1 || fail "安装后的程序无法运行。macOS 如提示无法打开，请执行：xattr -d com.apple.quarantine $target"

printf '✓ koklam %s 已安装到 %s\n' "$version" "$target"
case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) printf '⚠ %s 不在 PATH 里，请把它加入 PATH 后重新打开终端\n' "$install_dir" ;;
esac

printf '\n下一步：\n'
printf '  1. 配置云端地址（写入 ~/.zshrc 或 ~/.bashrc 可长期生效）：\n'
printf '       export KOKLAM_API_BASE_URL=%s\n' "$API_BASE_URL"
printf '  2. 扫码登录（用 Koklam App 扫一扫并确认）：\n'
printf '       koklam agent login\n'
printf '  3. 给你的 AI 助手安装 Skill：\n'
printf '       koklam skill install\n'
