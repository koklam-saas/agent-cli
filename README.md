# Koklam 商户 AI 助手 CLI（`@koklam/agent-cli`）

`koklam` 是一个命令行工具，让 AI 助手（Codex、Claude Code、豆包电脑版等）用**商户自己的账号**查看 Koklam 门店的营业额、收款构成、商品资料和库存预警。

- **全部只读**：不能改价、下架、退款或调整库存。云端对这类登录强制只读，任何写操作都会被拒绝。
- **用你自己的权限**：能看到哪些门店、哪些数据，取决于你扫码登录的那个账号；没有权限的查询会被拒绝。
- **数据口径**：来自 Koklam 云端归档，不是门店收银机的实时状态。

## 系统要求

程序是一个单文件可执行程序，自带运行时（Node.js 24.22.2），**不需要另外安装 Node.js**（用 npm 安装时例外，见下文）。系统要求与这个运行时一致：

| 系统 | 要求 |
| --- | --- |
| macOS | 13.5 及以上；Apple 芯片（arm64）或 Intel（x64） |
| Linux | glibc 2.28 及以上（Ubuntu 20.04、Debian 10、RHEL 8 及更新的版本）；x64 或 arm64；不支持 Alpine 等 musl 系统 |
| Windows | 10 及以上，x64 |

依据：[Node.js 24 的平台支持说明](https://nodejs.org/en/blog/migrations/v22-to-v24)。

## 安装

### 方式一：安装脚本（推荐）

macOS / Linux，在终端里执行：

```sh
curl -fsSL https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.sh | sh
```

Windows，在 PowerShell 里执行：

```powershell
irm https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.ps1 | iex
```

脚本就是本仓库的 `install.sh` / `install.ps1`，可以先阅读再执行。它从 GitHub Releases 下载当前平台的程序，**先核对 SHA-256 校验清单，通过后才解压、安装并运行**。

| | macOS / Linux | Windows |
| --- | --- | --- |
| 安装位置 | `~/.local/bin/koklam` | `%LOCALAPPDATA%\koklam\bin\koklam.exe`（自动加入用户 PATH） |
| 指定版本 | `KOKLAM_CLI_VERSION=0.2.0` 加在命令前 | 用下方带参数的写法，加 `-Version 0.2.0` |
| 指定目录 | `KOKLAM_INSTALL_DIR=<目录>` 加在命令前 | 用下方带参数的写法，加 `-InstallDir <目录>` |

macOS / Linux 指定版本的写法：

```sh
curl -fsSL https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.sh | KOKLAM_CLI_VERSION=0.2.0 sh
```

Windows 指定版本或目录时改用这种写法（参数写在最后）：

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.ps1))) -Version 0.2.0
```

### 方式二：npm（本机已有 Node.js 18 及以上）

```sh
npm install -g @koklam/agent-cli
```

npm 会按当前系统自动带上对应的程序包（下载量约 40 MB），不需要执行安装脚本。

### 验证

```sh
koklam --version
koklam --help
```

## 配置云端地址

商户命令**必须**显式配置云端地址，程序不内置任何默认地址：

```sh
export KOKLAM_API_BASE_URL=http://103.236.88.53:35590
```

写入 `~/.zshrc` 或 `~/.bashrc` 可长期生效。Windows：

```powershell
setx KOKLAM_API_BASE_URL http://103.236.88.53:35590
```

然后重新打开终端。

> 注意：当前地址是 IP + HTTP，传输不加密——登录令牌和查询到的营业数据在网络上以明文传输，同一网络中的第三方有可能看到或篡改。启用正式 HTTPS 域名后，把这个变量换成新地址即可，命令不变。

## 登录

```sh
koklam agent login
```

1. 终端显示二维码，同时把二维码图片保存到 `~/.koklam/agent/qr-<时间戳>.png`。
2. 用 **Koklam App** 扫一扫，在手机确认页核对：请求方是「koklam CLI」、操作系统与有效期，以及提示语「Agent 将以你的身份读取你有权查看的营业数据，并可能发送给你所用的 AI 平台」。
3. 确认后登录自动完成。二维码 **120 秒**内有效；在 App 上拒绝或二维码过期都会以对应错误结束，重新执行即可。

登录有效期由服务端决定（当前为 7 天），过期、被移除后重新扫码。常用命令：

```sh
koklam agent status --json   # {"ok":true,"data":{"logged_in":true,"tenant_id":"…","user_name":"…","expires_in":604800}}
koklam agent logout          # 云端登出并删除本地会话
```

`agent status` 会向云端探活：网络不通时返回 `NETWORK_ERROR`，不代表登录已失效。

### 让 AI 助手代为操作时

助手可以把二维码展示给你，**但确认必须由你本人在 App 上完成**。助手拿不住长时间运行的进程时，分两步：

```sh
koklam agent login --begin --json     # 输出 {"ok":true,"data":{"qr_image_path":"…","qr_content":"…","expires_in":120}} 后立即返回
# ……助手把 qr_image_path 指向的图片展示给你，你在 App 上确认……
koklam agent login --complete --json  # 轮询到确认结果，输出 {"ok":true,"data":{"logged_in":true,…}}
```

## 给 AI 助手安装 Skill

Skill 是一份说明，告诉 AI 助手有哪些命令、怎么调用、怎么理解返回结果。

```sh
koklam skill install                          # 默认装到 ~/.agents/skills/koklam/
koklam skill install --dir ~/.codex/skills    # Codex 用户：装到 Codex 的 Skill 目录
```

- `--dir` 必须是绝对路径（支持前导 `~`），相对路径会被拒绝。
- 只覆盖 `koklam` 自己的 Skill 目录（按 `SKILL.md` 里的 `name: koklam` 识别）；目标目录里已有的其它内容不会被动到。
- 其他 AI 助手：按它文档指定的 Skill 目录传 `--dir`。
- 升级 CLI 后重新执行一次，Skill 会同步更新。

可以直接把下面这段话发给 AI 助手：

> 请参考 https://github.com/koklam-saas/agent-cli 的 README，帮我安装 Koklam 商户 CLI（`koklam`）并安装 Skill。然后引导我扫码登录：执行 `koklam agent login`，把二维码图片展示给我，**确认必须由我在手机上完成**，不要替我确认。登录成功后用 `koklam stats daily` 查询今天的营业概览。

## 豆包电脑版

仓库的 `doubao-plugin/` 目录是豆包电脑版的个人插件，包含连接器声明（安装命令 `npm install -g @koklam/agent-cli`、登录命令 `koklam agent login`、状态检查 `koklam agent status --json`）和同一份 Skill。

> 侧载入口与步骤**尚未实测**，本节待补充。在此之前，可以在豆包电脑版里让 AI 助手按上面的 README 安装并引导登录。

## 命令清单

所有命令都支持 `--json` 输出机器可读结果；金额与 ID 均为十进制字符串，分页固定每页 20 条。

| 命令 | 用途 |
| --- | --- |
| `koklam store search --keyword <关键词>` | 按门店名关键词查询授权范围内的门店候选，用于把门店名解析成门店 ID |
| `koklam stats daily [--date YYYY-MM-DD]` | 指定日期（默认今天）的营业概览：营业额、订单数、客单价、退款额（云端归档口径） |
| `koklam stats trend [--days 1-31] [--store <名或ID>]` | 近 N 日（默认 7，含今天）每日营业额与订单数，按店逐条；省略 `--store` 返回授权范围内的全部门店 |
| `koklam payment daily --store <名或ID> [--date YYYY-MM-DD]` | 指定门店指定日期的收款概览：实收抵扣额、现金、挂账、均额等（不含找零、不扣退款，不代表渠道到账） |
| `koklam payment category --store <名或ID> [--date YYYY-MM-DD]` | 指定门店指定日期按分类的销售构成（明细小计口径）；占比按 subtotal / 同店合计计算 |
| `koklam product search --store <名或ID> --keyword <关键词> [--page N]` | 按关键词查询单店商品候选及基础价（不含实时库存） |
| `koklam product get <productId>` | 按 productId 查询商品名、分类、基础价与计量配置（不含库存） |
| `koklam inventory alerts --store <名或ID>` | 指定门店的活跃低库存预警（按最近触发时间倒序） |
| `koklam commands [--json]` | 列出全部可用命令、参数与所需权限 |

`--store` 可传门店名或门店 ID：名称精确命中优先，模糊匹配到多家时会报 `STORE_AMBIGUOUS`（退出码 2）并返回候选，让你选择。

## 输出与退出码

`--json` 时标准输出只有 JSON：成功为 `{"ok":true,"data":…}`，失败为 `{"ok":false,"error":{"code":"…","message":"…"}}`；进度与提示信息走标准错误输出。

| 退出码 | 含义 | 常见原因 |
| --- | --- | --- |
| 0 | 成功 | |
| 2 | 参数错误 | 未设置 `KOKLAM_API_BASE_URL`、参数缺失或格式不对；门店名匹配到多家（`STORE_AMBIGUOUS`，返回候选） |
| 3 | 认证失效 | 未登录、登录过期或在 App 上被移除（`NOT_LOGGED_IN` / `AUTH_REQUIRED`）→ 重新执行 `koklam agent login` |
| 4 | 服务端拒绝 | 没有对应权限（`FORBIDDEN`）、业务拒绝（`UPSTREAM_REJECTED`）、二维码过期或被拒绝（`QR_EXPIRED` / `QR_REJECTED`） |
| 5 | 网络、服务不可用或协议错误 | 云端地址不通、超时（`NETWORK_ERROR`）、服务维护中或被限流（`UPSTREAM_UNAVAILABLE`）、响应不符合约定（`INVALID_RESPONSE`）；稍后可重试，不影响已保存的登录 |

二维码过期（`QR_EXPIRED`）或在 App 上拒绝（`QR_REJECTED`）都是退出码 4，重新执行 `koklam agent login` 即可。

## 更新与卸载

```sh
koklam agent upgrade --check     # 只查询 npm 上的最新版本并提示，不下载、不自动替换
```

有新版本时按原安装方式重装：安装脚本重新执行一次；npm 执行 `npm install -g @koklam/agent-cli@latest`。更新后重新执行 `koklam skill install`。

卸载：

```sh
koklam agent logout                                      # 先让云端令牌作废
rm ~/.local/bin/koklam                                   # 安装脚本方式；Windows 删除 %LOCALAPPDATA%\koklam 目录
npm uninstall -g @koklam/agent-cli                       # npm 方式
rm -r ~/.koklam/agent ~/.agents/skills/koklam            # 本地会话与已安装的 Skill（按需）
```

## 数据与安全

- 程序只与 `KOKLAM_API_BASE_URL` 指定的云端通信；`koklam agent upgrade --check` 额外访问 npm 源，只查询包的版本号。
- 登录态是一枚短时访问令牌，保存在本机 `~/.koklam/agent/session.json`（仅本人可读）；程序不保存账号密码，也没有自动续期，过期后重新扫码。
- 你查询到的营业数据会出现在 AI 助手的对话里，进而发送给你所使用的 AI 平台；登录确认页对此有明确提示。
- 可以随时在 Koklam App 的「登录设备」中查看并移除「AI 助手」登录。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `KOKLAM_API_BASE_URL` | 是 | 云端地址，例如 `http://103.236.88.53:35590` |
| `KOKLAM_NPM_REGISTRY` | 否 | `koklam agent upgrade --check` 使用的 npm 源；不设置时先查官方源，失败再查 npmmirror |
| `KOKLAM_SESSION_DIR` | 否 | 数据目录，默认 `~/.koklam`（登录会话与二维码图片都在它下面的 `agent/`） |

## 常见问题

**`koklam: command not found`**
安装目录不在 PATH 里。macOS / Linux 把 `~/.local/bin` 加入 PATH（例如在 `~/.zshrc` 里加 `export PATH="$HOME/.local/bin:$PATH"`）后重新打开终端；Windows 重新打开终端。

**macOS 提示「无法打开」或「已损坏，应将它移到废纸篓」**
程序没有经过 Apple 公证。用安装脚本安装的不会触发；如果你是从浏览器手动下载后双击运行的，执行 `xattr -d com.apple.quarantine ~/.local/bin/koklam` 去掉隔离属性，或改在终端里运行。

**Windows 提示「已保护你的电脑」**
程序没有数字签名。从终端运行不会触发；如果双击 exe 时出现该提示，选「更多信息 → 仍要运行」。

**本机已有一个同名的 `koklam` 命令**
安装脚本发现目标位置是符号链接时会拒绝覆盖。确认要替换：在命令前加 `KOKLAM_INSTALL_OVERWRITE=1`；想并存：用 `KOKLAM_INSTALL_DIR=<目录>` 装到别处。

**GitHub 下载很慢或失败**
稍后重试，或改用 npm 方式安装；也可以在 Releases 页面手动下载 `koklam-<版本>-<平台>.tar.gz` 和 `SHA256SUMS-<版本>`，自行核对 SHA-256 后解压。

**提示 `GLIBC_2.28 not found`（或更高的 `GLIBC_x.xx`）**
系统太旧，不在支持范围内。

**查询返回没有权限（退出码 4）**
当前登录账号没有对应权限，请联系门店管理员在 Koklam 里为账号开通。

**企业网络把 `@koklam` 这个 scope 映射到了别的 npm 源**
安装时显式指定官方源：`npm install -g @koklam/agent-cli --@koklam:registry=https://registry.npmjs.org/`。

---

以下面向维护者。

## 构建

构建需要 Node.js **24.22.2**（见 `.node-version`，构建脚本会校验；五个平台必须用同一版本，二进制内嵌的就是它）：

```sh
npm ci
npm run build          # → dist/<platform>-<arch>/koklam[.exe]
```

`npm run build` 把 `src/bin/koklam.mjs` 打成 CommonJS 单文件，生成内嵌 Skill 资产（`koklam-skill.json`，键为 `skills/koklam/` 下的相对路径）的 SEA blob，复制当前 Node 可执行文件并注入，macOS 上做 ad-hoc 重签，最后用 `koklam --version` 冒烟（标准错误输出必须为空）。`src/` 不完整时会直接报错，不会静默产出。

以下都是实测结论，改动构建前请先读：

- **SEA 主脚本固定按 CommonJS 加载**：esbuild 必须输出 `cjs`，不能有顶层 `await`；主脚本的 `require()` 只认内置模块。`import.meta` 在 CJS 输出里为空，磁盘回退分支只在非 SEA 下执行，esbuild 的 `empty-import-meta` 警告属预期。
- **macOS 上 postject 必须带 `--macho-segment-name NODE_SEA`**：Node 只在该段里找 blob，找不到时不判空直接解引用，表现为启动即 `SIGSEGV`。
- **blob 与被注入的必须是同一份 Node**：两者都取自 `process.execPath`。
- `node:sea` 的 `getAsset()` / `getRawAsset()` 在 24.22.2 下**同步**返回 `ArrayBuffer`（不是 Promise，也没有 `getAssetAsBuffer`）；非 SEA 环境调用会抛错，先判 `isSea()`。
- SEA 配置里的相对路径相对**当前工作目录**解析，构建脚本一律用绝对路径。

打包：

```sh
npm run pack:release   # 需要五个平台的 dist/ 产物 → dist/release/*.tar.gz + SHA256SUMS-<版本>
npm run pack:npm       # → dist/npm/ 下 5 个平台包 + 主包 + SHA256SUMS-npm-<版本>，并打印发布顺序
```

## 发布流程

1. **版本号**只改 `packages/main/package.json` 的 `version`（唯一事实源）。`src/` 与 `doubao-plugin/` 由内部仓库同步生成并校验版本一致，不要在本仓库手改。
2. 推送 tag：`git tag v<版本> && git push origin v<版本>`。CI（`.github/workflows/release.yml`）先校验 tag 与版本一致，再在五个平台各自构建，然后创建 GitHub Release（5 个 `koklam-<版本>-<平台>.tar.gz` + `SHA256SUMS-<版本>`），最后产出 npm tarball artifact。`workflow_dispatch` 可只构建、不发布。
3. **发布到 npm 在本机执行**（CI 不发布）：

   ```sh
   gh run download <run-id> --name npm-tarballs --dir dist/npm
   cd dist/npm && shasum -a 256 -c SHA256SUMS-npm-<版本>
   npm whoami --registry=https://registry.npmjs.org
   ```

   按 `npm run pack:npm` 打印的顺序发布：**先 5 个平台包，后主包**（主包用 `optionalDependencies` 引用平台包，顺序反了会装不出可用的 `koklam`）。每条命令都必须带 `--@koklam:registry=https://registry.npmjs.org/`——npm 选源时 scope 映射的优先级高于 `publishConfig.registry`，执行发布的机器如果把 `@koklam` 映射到了别的源，不加这个参数会把包发到错误的源。先用 `--dry-run` 确认输出里有 `Publishing to https://registry.npmjs.org/`：

   ```sh
   npm publish koklam-agent-cli-darwin-arm64-<版本>.tgz --@koklam:registry=https://registry.npmjs.org/ --dry-run
   npm publish koklam-agent-cli-darwin-arm64-<版本>.tgz --@koklam:registry=https://registry.npmjs.org/ --otp=<6位验证码>
   # ……其余 4 个平台包同理，最后才是主包：
   npm publish koklam-agent-cli-<版本>.tgz --@koklam:registry=https://registry.npmjs.org/ --otp=<6位验证码>
   ```

4. 验证：`npm view @koklam/agent-cli version --@koklam:registry=https://registry.npmjs.org/`（`--registry` 同样会被 scope 映射盖掉）；在一台干净机器上安装并执行 `koklam --version`、`koklam agent upgrade --check`；用安装脚本重装一次确认 Release 资产可下载、校验通过。

## 仓库结构

| 路径 | 说明 |
| --- | --- |
| `packages/main/` | 发布到 npm 的主包：`package.json`（版本号唯一事实源、5 个平台可选依赖）与启动器 `launcher/koklam.mjs`（按平台找到程序包并转发参数、退出码与信号；不使用 postinstall） |
| `packages/platform/package.template.json` | 平台包清单模板（带 `os` / `cpu` 限制，npm 安装时自动只装匹配的那个） |
| `scripts/build-sea.mjs` | 构建单文件二进制 |
| `scripts/platforms.mjs` | 平台表（构建、Release 资产、npm 包共用） |
| `scripts/pack-release.mjs` / `scripts/pack-npm.mjs` | 打 GitHub Release 资产 / npm tarball |
| `scripts/sync.mjs` | 维护者使用：从内部仓库同步商户命令子集到 `src/` 与 `doubao-plugin/`，并校验版本一致、引用闭包与不含内部运维常量 |
| `src/` | 编译进二进制的商户命令与 Skill（由 `scripts/sync.mjs` 从内部仓库同步生成，不要手改） |
| `doubao-plugin/` | 豆包电脑版个人插件 |
| `install.sh` / `install.ps1` | 安装脚本（校验后安装） |
| `.github/workflows/release.yml` | 发布流水线 |

根目录的 `package.json` 是私有的构建工具包，不发布；可发布的是 `packages/main`。

## 许可

未附带开源许可（UNLICENSED），保留所有权利。
