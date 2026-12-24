# Koklam 商户 AI 助手 CLI（`@koklam/agent-cli`）

`koklam` 让 Codex、Claude Code、豆包电脑版等外部 AI 助手使用商户授权的工具。门店和工具范围由商户核准。工具目录与小柯使用同一个服务端执行器。

查询直接返回结果。需要确认的写入只生成待确认单，商户必须在 Koklam App 审核；CLI 只能查询回执，不能代替商户确认。当前不提供分类删除。

## 环境要求

需要 Node.js **22 或更新版本**（`node -v` 查看）。本包没有任何第三方依赖。

## 安装

```sh
npm install -g @koklam/agent-cli
koklam --version
koklam --help
```

## 配置云端地址

程序没有默认地址。先向门店管理员或 Koklam 服务提供方获取 **HTTPS** 云端地址；CLI 会把地址和会话一起保存，令牌只发回签发它的地址：

```sh
export KOKLAM_API_BASE_URL=https://api.example.com
```

写入 `~/.zshrc` 或 `~/.bashrc` 可长期生效。Windows：

```powershell
setx KOKLAM_API_BASE_URL https://api.example.com
```

然后重新打开终端。

> 更换地址后需要重新执行 `koklam agent login`，已保存的登录不会自动切到新地址。

## 登录

```sh
koklam agent login --grant "$KOKLAM_GRANT_ID"
```

1. 在 Koklam App「设置 → 账号安全 → Agent 授权」选择门店和工具，复制授权 ID。CLI 在终端显示二维码，并把图片保存到 `~/.koklam/agent/qr-<时间戳>.png`。
2. 用 **Koklam App** 扫一扫，核对请求方、有效期、门店和工具后由你本人批准。二维码有效期 **120 秒**。
3. 登录完成后运行 `koklam commands --json` 核对工具。看不到目标工具时，检查授权，不要猜工具名或直接请求业务接口。

登录有效期由服务端决定（当前为 7 天），过期、被移除后重新扫码。常用命令：

```sh
koklam agent status --json   # {"ok":true,"data":{"logged_in":true,"tenant_id":"…","user_name":"…","expires_in":604800}}
koklam agent logout          # 云端登出并删除本地会话
```

`agent status` 会向云端探活：网络不通时返回 `NETWORK_ERROR`，不代表登录已失效。

### 让 AI 助手代为操作时

助手可以把二维码展示给你，**但确认必须由你本人在 App 上完成**。助手拿不住长时间运行的进程时，分两步：

```sh
koklam agent login --grant "$KOKLAM_GRANT_ID" --begin --json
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

> 帮我安装 Koklam CLI 和 Skill。用我提供的授权 ID 发起扫码，把二维码展示给我，由我在手机上确认。登录后先读取 `koklam commands --json` 与 `koklam skill list --json`，再按工具说明查询营业概览。

## 豆包电脑版

仓库的 `doubao-plugin/` 提供豆包电脑版个人插件配置和同一份入口 Skill。商户完成上面的 CLI 扫码登录后，豆包使用同一个本机会话；不得替用户扫码确认。

## 命令清单

按本次授权加载工具和 Skill，不在本地另存业务清单：

| 命令 | 用途 |
| --- | --- |
| `koklam commands --json` | 发现当前授权的工具和参数 Schema |
| `koklam skill list --json` | 读取此授权可用的已发布业务 Skill |
| `koklam tool call <name> --args '<JSON 对象>' --json` | 按服务端 Schema 调用工具；数字 ID 以十进制字符串传递 |
| `koklam tool status <confirmationId> --json` | 查询当前授权发起的确认单及真实执行回执 |

收到待确认单时，把服务端的 `reviewUrl` 交给商户在 App 打开。只有回执显示执行成功才算完成；确认单生成或链接打开不等于写入成功。

## 输出与退出码

`--json` 时标准输出只有 JSON：成功为 `{"ok":true,"data":…}`，失败为 `{"ok":false,"error":{"code":"…","message":"…"}}`；进度与提示信息走标准错误输出。

| 退出码 | 含义 | 常见原因 |
| --- | --- | --- |
| 0 | 成功 | |
| 2 | 参数错误 | 缺少 HTTPS 地址、参数不符合工具 Schema 或传入超出安全范围的整数 |
| 3 | 认证失效 | 未登录、过期或登录被移除（`NOT_LOGGED_IN` / `AUTH_REQUIRED`），使用有效授权重新扫码 |
| 4 | 服务端拒绝 | 没有对应权限（`FORBIDDEN`）、业务拒绝（`UPSTREAM_REJECTED`）、二维码过期或被拒绝（`QR_EXPIRED` / `QR_REJECTED`） |
| 5 | 网络、服务不可用或协议错误 | 云端地址不通、超时（`NETWORK_ERROR`）、服务维护中或被限流（`UPSTREAM_UNAVAILABLE`）、响应不符合约定（`INVALID_RESPONSE`）；稍后可重试，不影响已保存的登录 |

二维码过期（`QR_EXPIRED`）或在 App 上拒绝（`QR_REJECTED`）都是退出码 4。重新登录时须提供仍有效的授权 ID。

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
| `KOKLAM_API_BASE_URL` | 登录时必填 | 云端地址，例如 `https://api.example.com`；登录时读取并随会话保存 |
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

## 许可

未附带开源许可（UNLICENSED），保留所有权利。
