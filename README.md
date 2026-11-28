# Dlow Pet Agent

本地优先的白熊桌面 Agent。桌宠、随手聊、桌面控制台与 Pi Web 网页工作台共用同一套会话和任务。提醒由 Rust 独立调度，模型与浏览器按需运行。

独立于 New API 仓库。DlowAPI / New API 通过兼容 API 接入，不随客户端运行或分发其服务端。

已完成内容、当前实现边界和后续待办的详细汇总见 [项目进展与后续计划](PROJECT_STATUS.md)。

## v0.2 预览范围

- **Office 与文本文件**：选择 DOCX、XLSX、PPTX、TXT、MD、CSV、JSON；在应用内预览文字/单元格；模型可修改 Word/PPT 文字、Excel 单元格，或按简单模板生成真实可编辑文件。结果另存副本，原文件保持不变。无需安装 Office、Python 或解析工具。
- **专用浏览器**：随包内置固定 Playwright / Chrome for Testing 运行包，支持访问网页、读取内容、填写输入框、点击和滚动。使用独立浏览会话，不接管用户的日常浏览器。站点访问与写入按任务授权；提交、保存、删除等操作单独确认。密码由用户在浏览器中输入。
- **Pi Web 核心界面适配**：使用固定上游版本的 ChatInput、MessageView 与国际化组件，网页通过受保护的本机服务连接同一个 Rust 宿主与 Pi Runtime。见 [适配范围](docs/adr-0002-web-and-capabilities.md)。不额外启动第二个 Agent 引擎。
- **可选账户**：密码、2FA 或账户访问令牌登录 New API，读取本人钱包及各份订阅的用量、剩余、到期和恢复信息。不登录仍可使用本地功能和自己的模型 API。模型 Key 限额可单独查询，未设 Key 上限不会被显示成无限钱包余额。
- **桌宠与提醒**：透明白熊、眨眼、拖动、托盘、隐藏、整窗穿透与恢复；本地单次提醒、完成、延后、取消和重启补偿。
- **蓝色品牌**：浅蓝、青蓝、深海蓝；中文与英文界面；白熊皮肤独立于任务、数据与权限。

本版本是开发预览。通用桌面鼠标键盘控制、屏幕翻译、Coding Agent、社区插件安装、周期提醒、皮肤导入、更新回退与正式发行签名尚未交付。截图翻译后移，不采用依赖用户安装 OCR 的路线。

## 普通用户使用

macOS 提供应用包，Windows 目标是单个正常安装程序。Node、浏览器与文件处理组件由构建流程装入应用；用户不运行终端、不安装开发工具或 Chrome。Windows 安装配置包含 WebView2 离线安装器。

当前本机验证平台是 Apple Silicon Mac；内置浏览器的最低系统要求为 macOS 13。Windows 与 Intel Mac 仍需各自构建和实机验收，不能据此宣称已全面支持。

1. 启动后出现白熊，点击打开随手聊；展开图标打开 Pi Web 网页工作台。
2. 在桌面控制台设置中填写自己的模型 API Key。默认兼容地址为 `https://www.dlowapi.me/v1`，模型可修改。
3. 添加文件，说明要修改或生成的内容。结果以真实文件卡片展示，可预览、导出或用默认应用打开。
4. 需要查看账户余额和订阅时再选择登录。账户登录和模型密钥独立，不会自动创建用户 API Key。

网页密码登录若被站点的人机验证策略拦截，可先在其官网完成登录，再用本人账户访问令牌连接。账户访问令牌与模型 `sk-` 密钥不同。

## 开发与构建

开发机需要 Bun、Node **22.22.0**、Rust stable 与平台原生构建工具；终端用户不需要这些组件。macOS 使用 Xcode Command Line Tools。

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build       # 首次从官方源准备固定浏览器；构建生产 UI、运行包与许可清单
bun run test
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
bun run desktop     # 原生开发
bun run dev         # 离线 UI 预览，不连接账户或模型
```

保留已有 M0 安装包时使用：

```sh
bun run desktop:preview
```

该命令生成 `apps/desktop/src-tauri/target/release/bundle/macos/Dlow Pet Preview.app`，使用独立标识与数据目录，不覆盖正在运行的 `Dlow Pet.app`。初次启动会只读导入旧版的模型设置，并将已有密钥安全迁移到预览版的凭据命名空间；不会复制或修改旧版对话、提醒和账号登录。

`bun run desktop:build` 构建通常名称的应用（macOS 为 app，Windows 为 nsis），仅在准备替换开发构建时使用。网页客户端使用生产构建，修改页面后运行 `bun run build` 更新网页资源。

## 数据与权限

- Rust 独占写入 `companion.sqlite`：提醒、设置、任务、会话索引和文件记录。
- Node 独占写入 `sessions/*.json`：消息、工具记录、请求去重与已加载能力。中断任务不自动重跑；当前预览版要求新建会话继续。
- 导入文件复制为应用内不可变快照，按会话隔离；产物位于应用私有文件库，只有真实写入并登记后才显示文件卡片。
- 密钥和账户会话存储在系统凭据库中。模型密钥绑定到规范化的接口地址与应用变体；修改地址不会把旧 Key 自动发给新服务。账号登录与模型 Key 分开管理。
- Host / Runtime 使用私有 stdin/stdout。网页只监听 `127.0.0.1`，通过一次性开启链接、短期 HttpOnly 会话、实例专属 Cookie 路径和严格 Host/Origin 检查访问固定产品命令；没有任意进程、目录或终端接口。
- 工具按需加载。没有任务且无活跃网页交互五分钟后关闭 Runtime；网页 SSE 订阅本身不续命。浏览器跟随 Runtime 关闭，只清理已登记的自有进程。
- 应用运行时，模型断网或 Runtime 关闭不影响保存好的提醒。退出、关机、休眠期间错过的提醒在恢复后显示。

文件最多 8 MiB，一次最多四个。Office 预览为文字/单元格内容，不是完整页面排版渲染；修改范围是文字与常规单元格，复杂公式、图表编辑、扫描件和旧版 DOC/XLS/PPT 转换不在当前范围。浏览器新窗口、下载和复杂网站流程仍需继续完善。

联调可用 `DLOW_PET_DATA_DIR` 指向隔离数据目录。生成资源、浏览器构建缓存和验证数据被 Git 忽略；不要在其中保存真实凭据文件。

## 依据

- [产品规划](docs/product-plan.md)
- [受控 Runtime 决策](docs/adr-0001-controlled-runtime.md)
- [网页、能力与账户接入决策](docs/adr-0002-web-and-capabilities.md)
- [M0 历史验收](docs/m0-verification.md)
- [v0.2 验证记录](docs/v0.2-verification.md)
- [皮肤来源](assets/skins/white-bear/ATTRIBUTION.md)
- [第三方说明](THIRD_PARTY_NOTICES.md)
