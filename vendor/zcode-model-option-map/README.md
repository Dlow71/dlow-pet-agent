# ZCode 参数映射器

源码来自 https://github.com/zai-org/ZCode 的 `packages/model-option-map/src`，遵循 Apache-2.0；原始版权声明与许可证保留于本目录。该受限 CEL 解释器不使用 eval、Function 或网络，负责把模型选项转换为 JSON Merge Patch，并拒绝两个选项写入同一路径的冲突。

模型规则快照位于 `packages/contracts/data/model-rules.json`，采用 ZCode 公开分发的 revision 50；下载地址、日期和 SHA-256 见同目录 `model-rules.source.json`。本产品运行时仅使用打包快照，不请求 ZCode 的私有配置服务，不产生模型调用费用；实际对话由用户的模型供应商计费。

上游提交：`a4b4445141eb7d3b3e99eada9292775383bfc44e`；本地将模块引用后缀由 `.js` 改为 `.ts`，并将 Parser 的构造器参数属性展开为等价字段赋值，以兼容原生 Node 类型擦除测试。
