# context 元信息与错误码

## context（经营查询统一元信息）

`stats daily`、`stats trend`、`payment daily`、`payment category` 的返回都带 `context`，由云端在实际查询时生成，描述这次查询的真实生效范围。解释数字时必须以它为准，不要用用户的话或请求参数去猜。

| 字段 | 含义 |
|---|---|
| `source` | 固定 1 = 云端归档 |
| `queriedAt` | 查询完成时间（ISO 8601 含时区偏移）；不是归档水位 |
| `timeZone` | 服务端实际统计/投影时区 |
| `requestedStoreId` / `effectiveStoreId` | 请求的门店 / 实际生效的门店；单店查询两者一致，全店查询都是 `null` |
| `requestedShiftId` / `effectiveShiftId` / `effectiveOperatorId` / `effectiveDeviceId` | 按班次/操作员/设备收窄的真实过滤；这些命令里一般为 `null` |
| `date` / `startTime` / `endTime` / `timeField` | 实际统计的日期区间与时间字段（`payTime` / `checkoutTime`）；`startTime` 含、`endTime` 不含 |
| `amountUnit` | 固定 1 = 云端原金额主单位，不要再除以 100 |
| `currencyCode` | 固定 `null`：没有已确认的交易币种，不要加货币符号、不要跨店相加 |
| `archiveCompleteness` | 固定 0 = 完整性未知；查询成功不代表数据已全部归档 |
| `delaySeconds` | 固定 `null`：没有同步延迟测量事实 |
| `warnings` | 整数码表，见下 |
| `reportingFacts[]` | 各授权门店现存的上报事实：`storeId`、`lastReceivedAt`、`lastHandledAt`、`receivedEventCount`、`pendingEventCount`、`handledEventCount`、`archiveOnlyEventCount`、`failedEventCount` |

`warnings` 码表：

| 码 | 含义 |
|---|---|
| 1 | 归档完整性未知 |
| 2 | 币种未知 |
| 3 | 金额字段缺失（有 `null`） |
| 4 | 进行中班次无关闭快照 |
| 5 | 订单为当前可变投影 |
| 6 | 仅返回一页 |
| 7 | 子明细被截断 |

解读 `reportingFacts` 时：有 `lastReceivedAt` 才说「最近一次收到上报是 X」，并分别说待处理/失败数量；没有现存事件只说「本次未查到上报记录」，不能说「从未上报」。

## 稳定错误码

失败时 `--json` 输出 `{"ok":false,"error":{"code":"…","message":"…","detail":{…}}}`，进程退出码如下。CLI 不会把失败伪装成空数据或零。

| code | 退出码 | 含义 | 处理 |
|---|---|---|---|
| `NOT_LOGGED_IN` | 3 | 本地没有会话 | 执行 `agent login` |
| `AUTH_REQUIRED` | 3 | 服务端 401：会话失效或被踢出 | 停止，请商户重新扫码 |
| `FORBIDDEN` | 4 | 服务端 403：没有权限或门店不在授权范围 | 告知无权限，不绕路 |
| `QR_EXPIRED` / `QR_REJECTED` | 4 | 登录挑战过期 / 被拒 | 告知商户，按需重来 |
| `UPSTREAM_REJECTED` | 4 | 服务端普通业务失败（其余 HTTP 4xx，或 HTTP 200 承载的 `R.code≠200`） | 原话转述 message，不猜原因，不重试 |
| `UPSTREAM_UNAVAILABLE` | 5 | HTTP 5xx / 429（含 HTTP 200 承载的 `R.code` ≥500） | 说明服务暂不可用，稍后重试一次 |
| `STORE_AMBIGUOUS` | 2 | `--store` 多命中或候选过多 | 用 `detail.candidates` 让用户选 |
| `INVALID_ARGUMENT` | 2 | 参数错误 / 未设置 `KOKLAM_API_BASE_URL` / 找不到门店 | 修正参数或补充信息 |
| `INVALID_RESPONSE` | 5 | 响应不是约定结构（含缺 `context` 头） | 说明异常，不截取字段，建议稍后重试 |
| `NETWORK_ERROR` | 5 | 连接失败或超时 | 说明网络问题，稍后重试一次 |

`STORE_AMBIGUOUS` 的 `detail.candidates` 形如 `[{"id":"3","name":"阿达烧烤"},{"id":"4","name":"阿达烧烤分店"}]`，只能用来让用户选，不能自行挑选。
