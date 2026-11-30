# ADR 0002：自包含能力包、Pi Web 客户端与可选账户

日期：2026-11-28。状态：v0.2 开发预览。

> 历史决策记录。v0.3 已接入工作空间、Pi 编程工具和高级模型设置，接入范围见 [ADR 0003](adr-0003-workspace-and-coding.md)。下文未开放 Shell、Git 工作区等描述仅对应 v0.2。

用户将产品优先级明确为“普通用户装好即可使用”：Office 与浏览器能力优先，不依赖用户安装 Node、Python、Office、Chrome 或 OCR。屏幕翻译后移，后续优先走截图与模型能力；不继续建设 OCR 路线。

## 能力接入

保留 Pi Agent Core 执行循环，使用 `CapabilityPlugin` 注册受信任的内置模块。平时仅展示少量基础工具和 `load_capability`；文件附件会直接激活 Office 工具。模块在会话中按需加载，每次真正调用仍由 Host 校验设置、会话与权限。Pi 1.6.1 的进行中执行上下文通过 `prepareNextTurnWithContext` 同步工具集合，不能只改 `agent.state.tools` 后假定当前循环自动更新。

Office 解析和生成使用可随 Node 分发的 JavaScript 库。ZIP 展开量、条目数、XML 部件与输出大小都有上限；宏和外部实体不执行。文字替换保留未改动的包部件及周围格式；Excel 保留现有样式并请求在兼容应用中重算公式。复杂排版/公式编辑不被宣传为全面保真。

浏览器使用随包固定的 Playwright 与 Chrome for Testing，保留 Chromium 沙箱，拥有独立会话。站点读取和填写/点击分开授权；提交、保存、删除等按钮单独确认，并在授权后检查目标标签与 URL 是否改变。密码输入由用户完成。当前未接管普通 Chrome 配置，也未开放下载、任意脚本执行、Shell 或原生桌面输入。

构建阶段从官方源准备浏览器，终端用户无需下载或安装开发工具。复制浏览器时保留相对符号链接，检查链接不逃逸打包目录。验证曾隐藏开发浏览器缓存，随包 Node/浏览器仍能操作真实本地网页。

## Pi Web 适配范围

复用上游 Pi Web 0.19.0 的 ChatInput、MessageView、国际化和所需客户端模块，固定 commit，保存来源、许可与修改清单。使用 Vite 构建客户端，替换与上游 Next.js 会话后端的耦合；不是给原生窗口改名。

网页有独立 HTML 入口，真正运行在系统浏览器。Rust 通过私有管道启动同一个 Node Runtime 的 loopback HTTP/SSE 服务；网页的固定产品命令回到 Rust 宿主执行，共用对话、任务、文件、授权和账户。未部署第二个 Agent 后台。

本轮没有复刻上游整个 AppShell、终端、MCP/插件管理、Git 工作区和会话分支功能。缺失端点返回拒绝或不支持，不能暗示上游所有功能已完成。

开启链接携带 60 秒有效、只能兑换一次的 bootstrap，页面立即清除 fragment。会话使用 HttpOnly / SameSite=Strict Cookie；每个 Runtime 使用随机路径前缀限制 Cookie 发送范围，避免普通 loopback 跨端口 Cookie 共享。所有写入要求精确 Origin，所有请求检查 Host，无任意目录静态服务或通用 invoke。CSP 禁止第三方脚本、远程图片、嵌套框架和跨站表单。活动且聚焦的网页续约；SSE 连接本身不续命。

## 账户与额度

登录完全可选。模型 API Key 与账户 Cookie/访问令牌分开存储，不互相冒用。密码登录沿用 New API 的 `/api/user/login` 与 `/api/user/login/2fa`；访问令牌携带本人 `New-Api-User`，仅读取 `/api/user/self` 和 `/api/subscription/self`。人机验证需要由用户在官网处理，不绕过站点保护。

钱包显示实际 `quota`；货币换算只使用站点 `/api/status` 的单位和汇率元数据，缺失时显示原始 quota。订阅分母取实例 `amount_total`，不替换为当前套餐额度、不跨实例相加百分比；`never` 周期不显示遗留恢复时间。订阅读取失败与“没有订阅”分开显示。Key 限额通过本人模型 Key 的只读 `/api/usage/token/` 单独查询，未设上限不代表钱包无限。

v0.2 将模型密钥绑定到规范化接口地址。更改 Base URL 后不会把旧 Key 发往新服务。Preview 采用独立标识与数据目录，安全复制既有模型配置/凭据供同一用户使用，不修改运行中的 M0。登录态按应用变体隔离。

## 发行边界

当前为本机 Apple Silicon 预览；浏览器要求 macOS 13。Windows 安装器已配置内置 WebView2 离线安装器，但 Windows/Intel Mac 构建、真机、代码签名、公证、升级回退与公开发行许可还需要独立验证。未测量新版待机与任务峰值内存，旧版内存结果不能作为新版测量。
