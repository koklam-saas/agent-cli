# 收款统计参考

所有 `--json` 输出都是 `{ok:true,data:…}`；下文的「返回」指 `data`。金额、ID 为十进制字符串，计数为整数。
两条命令都**必须**带 `--store`（门店 ID 或名称，解析规则见 SKILL.md 第 2 节）。

## koklam payment daily --store <名或ID> [--date YYYY-MM-DD] [--json]

- 所需权限：`payment:stats` 或 `cashier:revenue:view`
- 请求：`GET /system/payment/stats/overview?storeId=&date=`（省略 `--date` 由服务端取今天）
- 返回：`{context, data:{items:[{storeId, storeName, date, orderCount, paidAmount, cashAmount, creditAmount, averageAmount, totalAmount, discountAmount, depositAmount}]}}`
  - 统计集合：`checkoutTime` 当日、`payStatus=1` 的成功收据。
  - `paidAmount`：本次抵扣额合计，**不含找零、不扣退款、不代表支付渠道实际到账**（接口的 `totalRevenue` 同义字段不再提供）。
  - `cashAmount` 现金抵扣额；`creditAmount` 挂账抵扣额（不是渠道到账）。
  - `orderCount`：收据涉及的不同订单数，包含部分收款的订单；`averageAmount` = paidAmount / orderCount。
  - `totalAmount` / `discountAmount` / `depositAmount`：整单快照，含任意 Edge 收据时为 `null`，不要累加（会重复计算整单）。
  - 一行一家店；不同币种门店的行不可相加。
- 示例：`koklam payment daily --store 阿达烧烤 --date 2026-12-03 --json`
- 常见错误：`FORBIDDEN` → 两个权限都没有；`UPSTREAM_REJECTED` 且提示门店过多 → 指定门店（本命令本来就要求指定）。

## koklam payment category --store <名或ID> [--date YYYY-MM-DD] [--json]

- 所需权限：同上
- 请求：`GET /system/payment/stats/category-overview?storeId=&date=`
- 返回：`{context, data:{items:[{storeId, storeName, categoryId, categoryName, orderCount, subtotal}]}}`
  - `subtotal`：该分类订单明细的小计合计（明细小计口径）。它**不等于**按分类分摊的收据抵扣额——整单优惠无法按明细分摊；商品已删除或没有分类的明细不计入。
  - `orderCount`：该分类涉及的不同订单数。
  - 服务端不返回百分比：占比 = 某行 `subtotal` / 同店各行 `subtotal` 合计，由你计算，并说明是计算值；币种未知（`context.currencyCode` 为 null），不要给金额加货币符号。
  - 没有数据的分类不出现；`items` 为空表示该店当天没有可归类销售。
- 示例：`koklam payment category --store 阿达烧烤 --json`
- 常见错误：同上。
