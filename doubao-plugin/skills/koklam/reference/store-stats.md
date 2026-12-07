# 门店与营业统计参考

所有 `--json` 输出都是 `{ok:true,data:…}`；下文的「返回」指 `data`。金额、ID 为十进制字符串，计数为整数。

## koklam store search --keyword <关键词> [--json]

- 所需权限：`system:store:list`
- 请求：`GET /system/store/options?keyword=&pageNum=1&pageSize=20`（每页固定 20 条）
- 返回：`{source:2, data:{items:[{id, name, status}], total, pageNum, pageSize, hasMore}}`
  - `id` 门店真实 ID（后续 `--store` 直接用它最稳）；`name` 门店名；`status` 服务端原字符串码（以管理端字典为准，不要自行解释成营业状态）。
  - `source:2` 表示这是云端候选主数据，不是经营归档。
- 示例：`koklam store search --keyword 人民路 --json`
- 常见错误：`FORBIDDEN` → 账号没有 `system:store:list`；`hasMore:true` → 加更精确的关键词，不要把第一页当全部。

## koklam stats daily [--date YYYY-MM-DD] [--json]

- 所需权限：登录即可
- 请求：`GET /order/stats/daily-summary?date=`（省略 `--date` 由服务端按其时区取今天）
- 返回：`{context, data:{date, revenue, orderCount, avgTicket, refundedAmount}}`
  - `revenue`：`payTime` 当日订单的净已付合计（`SUM(paidAmount)`）。这是当前可变投影：之后发生退款会改变原支付日金额；全额退款/重结的订单会退出原统计日。
  - `orderCount` 订单行数；`avgTicket` = revenue / orderCount，两位 HALF_UP；`refundedAmount` 当日支付订单当前累计退款额，**不是**当日发生的退款流水。
  - 任何金额为 `null` 或 0 都不能推断「没上报」「没开张」或数据完整。
  - 口径是授权范围内全部门店合计，不是单店；要看单店用 `stats trend --store` 或 `payment daily --store`。
- 示例：`koklam stats daily --date 2026-12-03 --json`
- 常见错误：`--date` 不是真实日期或格式不是 `YYYY-MM-DD` → `INVALID_ARGUMENT`。

## koklam stats trend [--days 1-31] [--store <名或ID>] [--json]

- 所需权限：登录即可
- 请求：`GET /order/stats/recent-trend?days=7&storeId=`（`--days` 默认 7，范围 1–31，含今天）
- 返回：`{context, data:{items:[{storeId, storeName, days:[{date, revenue, orderCount}]}]}}`
  - 省略 `--store`：授权范围内全部门店逐店一条，适合多店对比；授权门店超过 50 家时服务端会要求指定门店。
  - 指定 `--store`：恰一条该店序列。
  - `days` 日期升序、含今天，条数等于请求的 `days`；每日 `revenue` / `orderCount` 口径同 `stats daily`。
  - 对比只用返回的数字；不同门店可能币种不同（`context.currencyCode` 为 null），不要跨店相加。
- 示例：`koklam stats trend --days 14 --store 人民路店 --json`
- 常见错误：`--days 0` / `--days 32` → `INVALID_ARGUMENT`；`--store` 多命中 → `STORE_AMBIGUOUS`，见 SKILL.md 第 2 节。
