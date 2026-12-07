## 安装

macOS / Linux（无需安装 Node.js）：

```sh
curl -fsSL https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.sh | sh
```

Windows（PowerShell）：

```powershell
irm https://raw.githubusercontent.com/koklam-saas/agent-cli/main/install.ps1 | iex
```

已有 Node.js 18 及以上：`npm install -g @koklam/agent-cli`

## 开始使用

1. 配置云端地址：`export KOKLAM_API_BASE_URL=http://103.236.88.53:35590`（Windows：`setx KOKLAM_API_BASE_URL http://103.236.88.53:35590`）
2. 扫码登录：`koklam agent login`
3. 给 AI 助手安装 Skill：`koklam skill install`

完整说明见仓库 README。下载包均可用本页的 `SHA256SUMS-<版本>` 核对。
