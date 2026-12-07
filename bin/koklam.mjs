#!/usr/bin/env node
// 商户公开入口（@koklam/agent-cli）：只注册 agent / commands / skill 与 P0 业务命令，
// 不含任何运维命令。共享 lib/agent/*、参数解析、{ok,data} 信封与退出码；云端地址只读 KOKLAM_API_BASE_URL。
import { runAgentCli } from '../lib/agent/commands.mjs';
import { CLI_VERSION } from '../lib/agent/agent-session.mjs';

const USAGE = `koklam ${CLI_VERSION} — Koklam 商户 AI 助手 CLI（只读）

用法：
  koklam agent login [--begin|--complete] [--json]
                                          扫码登录：输出二维码 PNG 路径与终端二维码，轮询至 App 确认后落盘会话
  koklam agent status [--json]           登录状态：logged_in / tenant_id / user_name / expires_in
  koklam agent logout [--json]           云端登出并删除本地会话
  koklam agent upgrade --check [--json]
                                          查询 npm 上的最新版本并提示；只提示，不下载、不自动替换
  koklam commands [--json]               封闭命令清单（名称、用途、参数、所需权限）
  koklam skill install [--dir <绝对路径，支持前导 ~>]
                                          安装 Skill（默认 ~/.agents/skills/koklam/；只覆盖 koklam 自己的 Skill 目录）
  koklam store search --keyword <关键词> [--json]
  koklam stats daily [--date YYYY-MM-DD] [--json]
  koklam stats trend [--days 1-31] [--store <名或ID>] [--json]
  koklam payment daily --store <名或ID> [--date YYYY-MM-DD] [--json]
  koklam payment category --store <名或ID> [--date YYYY-MM-DD] [--json]
  koklam product search --store <名或ID> --keyword <关键词> [--page N] [--json]
  koklam product get <productId> [--json]
  koklam inventory alerts --store <名或ID> [--json]
                                          --json 输出 {ok:true,data} / {ok:false,error:{code,message}}；
                                          金额与 ID 为十进制字符串，分页固定每页 20 条

环境变量：
  KOKLAM_API_BASE_URL      云端地址（agent login 必填，无默认值；例如 https://api.example.com）
                          登录时读取并随会话保存，之后的命令沿用登录时的地址；换地址后需重新登录

退出码：0 成功 / 2 参数错误 / 3 认证失效 / 4 服务端业务失败 / 5 网络错误、服务不可用或协议错误`;

const argv = process.argv.slice(2);
const [cmd] = argv;
if (cmd === '--version' || cmd === '-v') {
  console.log(CLI_VERSION);
} else if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(USAGE);
  process.exitCode = cmd ? 0 : 1;
} else {
  // 未注册的命令同样走 runAgentCli，按 INVALID_ARGUMENT 输出信封，而不是静默或拼接路由。
  runAgentCli(argv)
    .then((exitCode) => {
      if (exitCode) process.exitCode = exitCode;
    })
    .catch((err) => {
      console.error(`✗ ${err.message ?? err}`);
      process.exitCode = 2;
    });
}
