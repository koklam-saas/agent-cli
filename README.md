# Koklam 商户 AI 助手 CLI（`@koklam/agent-cli`）

`koklam` 是一个命令行工具，让 AI 助手（Codex、Claude Code、豆包电脑版等）用**商户自己的账号**查看 Koklam 门店的营业额、收款构成、商品资料和库存预警。

- **全部只读**：不能改价、下架、退款或调整库存。云端对这类登录强制只读，任何写操作都会被拒绝。
- **用你自己的权限**：能看到哪些门店、哪些数据，取决于你扫码登录的那个账号；没有权限的查询会被拒绝。
- **数据口径**：来自 Koklam 云端归档，不是门店收银机的实时状态。

## 环境要求

需要 Node.js **22 或更新版本**（`node -v` 查看）。本包没有任何第三方依赖。

## 安装

```sh
npm install -g @koklam/agent-cli
koklam --version
koklam --help
```

## 配置云端地址

程序不内置任何默认地址。执行 `koklam agent login` 时**必须**先配置云端地址；登录后它会随会话保存，之后的命令都沿用登录时的地址（令牌只会发回签发它的地址）：

```sh
export KOKLAM_API_BASE_URL=http://103.236.88.53:35590
```

写入 `~/.zshrc` 或 `~/.bashrc` 可长期生效。Windows：

```powershell
setx KOKLAM_API_BASE_URL http://103.236.88.53:35590
```

然后重新打开终端。

> 更换地址后（例如以后换成 HTTPS 域名）需要重新执行 `koklam agent login`，已保存的登录不会自动切到新地址。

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
| 2 | 参数错误 | 执行 `koklam agent login` 时未设置 `KOKLAM_API_BASE_URL`、参数缺失或格式不对；门店名匹配到多家（`STORE_AMBIGUOUS`，返回候选） |
| 3 | 认证失效 | 未登录、登录过期或在 App 上被移除（`NOT_LOGGED_IN` / `AUTH_REQUIRED`）→ 重新执行 `koklam agent login` |
| 4 | 服务端拒绝 | 没有对应权限（`FORBIDDEN`）、业务拒绝（`UPSTREAM_REJECTED`）、二维码过期或被拒绝（`QR_EXPIRED` / `QR_REJECTED`） |
| 5 | 网络、服务不可用或协议错误 | 云端地址不通、超时（`NETWORK_ERROR`）、服务维护中或被限流（`UPSTREAM_UNAVAILABLE`）、响应不符合约定（`INVALID_RESPONSE`）；稍后可重试，不影响已保存的登录 |

二维码过期（`QR_EXPIRED`）或在 App 上拒绝（`QR_REJECTED`）都是退出码 4，重新执行 `koklam agent login` 即可。

## 更新与卸载

```sh
koklam agent upgrade --check     # 只查询 npm 上的最新版本并提示，不自动替换
npm install -g @koklam/agent-cli@latest   # 有新版本时更新，然后重新执行 koklam skill install
```

卸载：

```sh
koklam agent logout                                      # 先让云端令牌作废
npm uninstall -g @koklam/agent-cli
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
| `KOKLAM_API_BASE_URL` | 登录时必填 | 云端地址，例如 `http://103.236.88.53:35590`；登录时读取并随会话保存 |
| `KOKLAM_NPM_REGISTRY` | 否 | `koklam agent upgrade --check` 使用的 npm 源；不设置时先查官方源，失败再查 npmmirror |
| `KOKLAM_SESSION_DIR` | 否 | 数据目录，默认 `~/.koklam`（登录会话与二维码图片都在它下面的 `agent/`） |

## 常见问题

**`koklam: command not found`**
npm 的全局安装目录不在 PATH 里。用 `npm prefix -g` 查看安装位置，把它的 `bin` 子目录加入 PATH 后重新打开终端。

**安装时提示 `Unsupported engine`，或运行 `koklam` 时报错**
Node.js 版本低于 22。用 `node -v` 确认后先升级 Node.js，再重新安装。

**企业网络把 `@koklam` 这个 scope 映射到了别的 npm 源**
安装时显式指定官方源：`npm install -g @koklam/agent-cli --@koklam:registry=https://registry.npmjs.org/`。

**提示 `GLIBC_2.28 not found`（或更高的 `GLIBC_x.xx`）**
系统太旧，跑不了 Node.js 22 及以上版本，先升级系统。

**查询返回没有权限（退出码 4）**
当前登录账号没有对应权限，请联系门店管理员在 Koklam 里为账号开通。

---

## 维护者说明

- 本仓库就是 npm 包本身：`package.json` 的 `version` 是版本号的唯一事实源，没有构建步骤。
- 公开仓库的提交会连同作者邮箱一起对外可见：提交前确认 `git config user.email` 用的是 GitHub 的 noreply 地址或工作邮箱，不要用个人邮箱。
- `bin/`、`lib/`、`skills/` 由内部仓库同步生成，**不要在本仓库手改**：改完内部仓库并统一三处版本号（内部仓库 `package.json`、`doubao-plugin/plugin.json`、本仓库 `package.json`）后执行 `npm run sync`，它会校验版本一致、模块引用闭包，以及不含内部运维侧常量。
- 发布：推送标签即自动发布，不用在本机登录 npm。版本号同步到本仓库后执行 `git tag v0.2.1 && git push origin v0.2.1`（标签是 `v` 加 `package.json` 的 `version`），`.github/workflows/publish.yml` 会校验两者一致，再用 npm Trusted Publishing 发布，结果在仓库的 Actions 页看。前提是 npmjs 上 `@koklam/agent-cli` 的 Settings → Trusted publishing 已登记组织 `koklam-saas`、仓库 `agent-cli`、工作流文件 `publish.yml`，并允许 `npm publish`。想确认登记是否生效，在 Actions 页手动运行一次该工作流（只演练，不上传），日志里出现 `oidc Successfully retrieved and set token` 即为已生效；出现 `oidc Failed token exchange request` 则是还没登记或登记内容与工作流不一致。
- 兜底（自动发布不可用时）：在本机执行 `npm publish --@koklam:registry=https://registry.npmjs.org/ --otp=<验证码>`。必须带 `--@koklam:registry` 这个参数——npm 选源时 scope 映射的优先级高于 `publishConfig.registry`，执行发布的机器如果把 `@koklam` 映射到了别的源，不加这个参数会把包发到错误的源。
- 发布后验证：`npm view @koklam/agent-cli version --@koklam:registry=https://registry.npmjs.org/`，并在干净目录安装后执行 `koklam --version`。

## 许可

未附带开源许可（UNLICENSED），保留所有权利。
