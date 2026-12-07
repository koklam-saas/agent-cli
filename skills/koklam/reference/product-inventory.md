# 商品与库存预警参考

所有 `--json` 输出都是 `{ok:true,data:…}`；下文的「返回」指 `data`。金额、ID 为十进制字符串，计数为整数。
这三条命令都**必须**带 `--store`（`product get` 除外，它直接用 `productId`）。

## koklam product search --store <名或ID> --keyword <关键词> [--page N] [--json]

- 所需权限：`system:product:query`
- 请求：`GET /system/product/options?storeId=&keyword=&pageNum=&pageSize=20`（`--page` 默认 1，每页固定 20 条）
- 返回：`{source:2, data:{items:[{id, storeId, basePrice, saleMode, productName, productType, priceUnitCode, status}], total, pageNum, pageSize, hasMore}}`
  - `id` 商品真实 ID，供 `product get` 使用；`basePrice` 基础价（币种未知，不加符号）。
  - `saleMode`：0 按件、1 重量；`priceUnitCode` 计价单位代码（按件默认 `piece`，称重固定 `g`）；`status` 服务端原字符串码。
  - 商品名是当前 `content-language` 下的名称；同名商品只是候选，不代表同一个商品。
  - **不含实时库存**；要看库存用 `inventory alerts`。
- 示例：`koklam product search --store 人民路店 --keyword 可乐 --json`
- 常见错误：`--keyword` 缺失或超过 200 字 → `INVALID_ARGUMENT`；`--page` 越过末页 → `INVALID_ARGUMENT`。

## koklam product get <productId> [--json]

- 所需权限：`system:product:query`
- 请求：`GET /system/product/{productId}`
- 返回：`{source:2, data:{id, storeId, categoryId, basePrice, saleMode, minWeightGrams, maxWeightGrams, weightStepGrams, productName, categoryName, priceUnitCode, status}}`
  - 重量字段（`minWeightGrams` / `maxWeightGrams` / `weightStepGrams`）为克数的十进制字符串；按件商品通常为 `null`。
  - 只读预览用：不含库存、不含完整翻译、不能用来改原模式/单位/规格。
- 示例：`koklam product get 1234567890123456789 --json`
- 常见错误：ID 不是十进制正整数 → `INVALID_ARGUMENT`；返回的 `id` 与请求不一致 → `INVALID_RESPONSE`（不要重试猜测）。

## koklam inventory alerts --store <名或ID> [--json]

- 所需权限：登录即可，但门店必须在账号授权范围内
- 请求：`GET /system/product/inventory-alert/list?storeId=&pageNum=1&pageSize=20`
- 返回：`{source:2, data:{items:[{storeId, productId, quantity, threshold, detectedAt, storeName, specId, name, unit}], total, pageNum, pageSize, hasMore}}`
  - `quantity` 当前可售余量、`threshold` 预警阈值，两者同单位；`unit` 计量单位代码（`piece` / `g`）。
  - `detectedAt`：首次进入预警集合的时间，Unix 毫秒（十进制字符串）。
  - 按 `detectedAt` 倒序；`items` 为空且 `total=0` 时直接说「暂无触发库存预警的商品」，不要再用关键词乱猜。
  - `hasMore:true` 时如实说明只展示本页。
- 示例：`koklam inventory alerts --store 人民路店 --json`
- 常见错误：`FORBIDDEN` → 门店不在授权范围；`STORE_AMBIGUOUS` → 先让用户选店。
