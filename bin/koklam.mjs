#!/usr/bin/env node
// 商户公开入口（@koklam/agent-cli）：只注册 agent / commands / tool / skill，不含运维命令。
import { runAgentCli } from '../lib/agent/commands.mjs';
import { CLI_VERSION } from '../lib/agent/agent-session.mjs';

const USAGE = `koklam ${CLI_VERSION} — Koklam 商户 AI 助手 CLI

用法：
  koklam agent login --grant <id> [--begin] [--json]
                                          以已分配的授权 ID 发起扫码登录，须由用户在 App 确认
  koklam agent login --complete [--json]  继续完成 --begin 发起的登录
  koklam agent status [--json]           登录状态：logged_in / tenant_id / user_name / expires_in
  koklam agent logout [--json]           云端登出并删除本地会话
  koklam agent upgrade --check [--json]
                                          查询 npm 上的最新版本并提示；只提示，不下载、不自动替换
  koklam commands [--json]               读取当前会话有权使用的工具和参数 Schema
  koklam tool call <name> --args '<JSON 对象>' [--json]
                                          按云端 Schema 调用工具；以云端回执为准
  koklam tool status <confirmationId> [--json]
                                          只查询当前授权下的确认状态和执行回执，不代替用户确认
  koklam skill list [--json]             读取当前会话有权使用的云端 Skill
  koklam skill install [--dir <绝对路径，支持前导 ~>]
                                          安装引导 Skill（默认 ~/.agents/skills/koklam/；只覆盖自身目录）
                                          --json 输出 {ok:true,data} / {ok:false,error:{code,message,detail?}}

环境变量：
  KOKLAM_API_BASE_URL      公网 HTTPS 云端地址（发起登录时必填，无默认值；例如 https://api.example.com）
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
