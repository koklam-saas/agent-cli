---
name: koklam
description: "使用商户本人的 Koklam 登录态，获取获授权的云端工具和业务 Skill，协助处理 Koklam 请求。"
---

# Koklam 商户 Agent 引导

1. 先用 `koklam commands --json` 读取授权工具目录。仅在收到 `NOT_LOGGED_IN` 或 `AUTH_REQUIRED` 时引导用户登录；其他失败如实说明，不绕过权限。
2. 发起登录前，确认 `KOKLAM_API_BASE_URL` 已设为用户的公网 HTTPS 云端地址，并取得用户提供的已分配授权 ID；缺少任一项就请用户提供，不猜测。用 `koklam agent login --begin --grant <id> --json` 创建二维码，展示 `qr_image_path` 指向的图片，请用户本人用 Koklam App 扫码并确认，再在有效期内执行 `koklam agent login --complete --json`。
3. 登录后重新获取目录，并用 `koklam skill list --json` 读取业务 Skill。按云端工具名、参数 Schema、`readOnly` 与 Skill 的 `promptContent` 办理，不猜测参数、业务口径或授权范围。
4. 使用 `koklam tool call <name> --args '<JSON 对象>' --json`；需要用户选择或确认时，展示实际选项或待确认内容。若回执提供 `reviewUrl`，请用户打开该链接，在 Koklam App 查看并亲自决定是否确认；不要自行构造链接或代为确认。
5. 若回执提供了确认 ID，使用 `koklam tool status <confirmationId> --json` 读取状态和执行回执；不能代替用户确认。查询成功不等于执行成功：只有 `status:1`（已执行）才按 `result` 报告结果；待确认、已接受但未执行、取消、过期或失败都不能说成执行成功。
6. 不读取、展示或记录会话文件及访问令牌。
