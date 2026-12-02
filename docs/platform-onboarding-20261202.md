# 平台能力目录、Canvas 接入与 Agent 创作工具

日期：2026-12-02（北京时间）。本轮实现分布在三个独立工作区：

- Agent：`/Users/dlow/Code/GlassJelly/dlow-pet-agent-ui`，`codex/workbench-refinement`。
- New API：`/Users/dlow/Code/GlassJelly/dlow-newapi-agent-onboarding`，`codex/platform-onboarding`。
- Canvas：`/Users/dlow/Code/GlassJelly/AIProducts/ai-canvas-agent-onboarding`，`codex/platform-onboarding`。

原 New API 工作区的输出目录和原 Canvas 工作区的文件生命周期、迁移 007 等未提交改动均保留，未混入本轮提交。Canvas 接入分支基于其已提交主线；发布时应先与这些在途改动整合并验收。

## 能力目录

New API 增加 `PlatformIntegration` 配置，在后台“计费与支付 → 分组定价”维护。分组用途是多选的 `text`、`image`、`video`、`audio`；沿用原分组标识、展示名称、可见范围和计费路由。分类元数据不授予额外权限。

- `groups`：分组能力。未配置时按模型接口元数据发现；空数组明确不参与自动接入。
- `models`：模型能力覆盖配置，用于混合分组、通过通用聊天协议提供的生图服务等特殊情况。
- `defaults`：各能力推荐的分组和准确模型 ID。
- `canvas_url`：Canvas 的 HTTPS origin，不含路径、查询、凭据或片段；仅开发环境允许 loopback HTTP。

明确的模型配置优先。已知生图/视频接口按输出能力分类；纯用途分组可细化通用聊天协议的歧义。混合分组中无法确定的模型需要明确标记。图片理解聊天模型仍属于 text，不会因为能输入图片而被划到图片生成。

`GET /api/user/self/platform` 返回当前账号真正可用的目录、推荐默认项和已启用的 Canvas 入口。排除 default，不暴露仅管理员可见的分组。推荐项不可用时回退到真实可用项；文本优先 gpt-6.1-sol。只允许特定赠送模型的权益不会被扩大成整组权限。

Agent 登录/同步时仅把 text 模型导入聊天供应商。纯生图、视频、音频供应商不再出现在聊天选择器；旧的自动接入生图供应商及其本机凭据会移除。手动配置供应商保留。旧版网关没有能力目录时，使用定价接口的 endpoint 元数据和少量已知生成模型族兼容规则；该兼容路径不是完整的新能力目录。

## 登录与凭据互通

不转发用户密码或一般账户访问令牌。桌面宿主使用现有 DLOWAPI 登录态申请 60 秒一次性票据，绑定随机 verifier 的 SHA-256、Canvas 接收方、账号状态和密码版本。票据仅存摘要，兑换以数据库原子更新保证单次使用。

桌面通过 HTTPS POST 把票据与 verifier 交给 Canvas。Canvas 后端使用服务环境里的共享秘密向 New API 兑换身份、能力目录和专用模型凭据，再建立自己的 HttpOnly 会话。

接口：

- New API：`POST /api/user/self/platform/canvas-ticket`，要求用户认证。
- New API：`POST /api/platform/canvas/exchange`，仅服务间使用，共享秘密验证 + 单次票据 + verifier。
- Canvas：`POST /api/auth/platform`，建立 Canvas 自己的会话。
- Canvas：`GET /api/platform/catalog`，仅当前登录用户可读取的无密钥目录。

SSO 是受限的产品间登录交接，不是完整 OIDC 实现。票据、会话和模型密钥不会出现在页面 URL、renderer 快照或模型上下文。New API 创建或复用各组独立的 DLOW Canvas 普通模型令牌，固定分组、关闭跨组回退并继承账号 IP 策略；这些令牌没有独立额度上限，仍受账号余额、订阅和服务端权限约束。已撤销令牌不会被静默重新启用。

Canvas 的迁移 `008_platform_onboarding.sql` 新增目录表和按用户隔离的凭据表。密钥用现有服务端加密机制保存；浏览器只接收模型和供应商元数据。登录后自动配置默认能力，供应商选择通过 `/api/newapi-groups/{group}/...` 路由到当前用户的对应密钥，避免同名模型串组。接入后不再要求用户手动选择四类密钥。自定义视频配置保留；旧版默认模型选择若不再有效，会回到平台推荐项。

## 客户端体验与工具

侧栏增加“创作”。使用独立的 WebContentsView：sandbox、contextIsolation 开启，Node integration 关闭，不加载主应用 preload。Canvas 的会话按用户隔离；退出或切换账号会关闭视图并清理本机对应网页存储。自定义 DLOW_PET_DATA_DIR 使用独立的系统凭据命名空间，隔离测试账号与主用户。

Canvas 桌面嵌入模式隐藏重复的全局导航和第二套 Agent 面板，跟随桌面主题；创作入口提供生图、视频、画布、素材四个页面切换，站点内跳转和刷新也保持桌面模式；主题变化不重载生成任务。在可用宽度 760px 以上，生图参数与结果并排，记录通过抽屉访问。设置、弹层和切换页面时原生视图隐藏，防止覆盖客户端控件。活动 Canvas 任务期间拒绝重连，失败重连保留已有视图。

Pi 增加按需加载的 canvas 能力，可在“内置工具”中关闭，不启动另一套 Codex Agent：

- `canvas_image_config`：读取真实可用参数和模型；Agent 每次最多生成 4 张。
- `canvas_generate_image`：提交异步任务，返回 taskId，不把提交成功当作生成完成。
- `canvas_generation_status`：默认等待至多 5 秒（支持 0–15 秒），返回实际状态；成功保存的图片会通过已认证 Canvas 会话下载并进入当前对话文件库。

图片回传限制为 8 MiB，校验 MIME 和文件签名；PNG/JPEG/WebP 及生成的 GIF 可预览和导出。GIF 仅作为生成产物开放，未扩大聊天图片输入格式。取消 Agent 会停止后续轮询和导入；已经提交给远程模型的生成请求可能继续，不声称远程费用或任务已撤销。

## 验证记录

代码和结果均按来源区分：

- New API 的 setting/service/model/controller/router 测试通过，覆盖分组多选、模型分类、权限目录、默认项回退、票据过期/接收方/verifier/重放/账号失效，以及分组令牌幂等和撤销。
- Canvas 的 Go 检查和独立 PostgreSQL 平台测试通过，覆盖登录 Cookie、密钥密文、默认绑定、账号隔离、能力隔离及真正的 HTTP 代理。
- 三个项目 TypeScript 检查通过。New API 新改前端文件 lint 和中英翻译检查通过。
- 原生跨项目测试启动真实 New API（隔离 SQLite）、Canvas（隔离 PostgreSQL）和 Electron/Pi，验证后台多选保存、聊天过滤、登录互通、自动绑定、嵌入导航、生成、图片存储、对话产物和退出清理。模型响应明确使用本地协议夹具。
- 另用此前创建的独立测试账号，实际调用生产网关的 gpt-image-2.6，一次、低质量、1024×1024，返回 HTTP 200。图片经过本地 Canvas 保存并导入原生 Agent 对话。该轮文本模型仍为明确的协议夹具，不代表真实 LLM 自主选择工具的质量验收。
- 此次真实生图观察到额度从 499455 变为 484455，消耗 15000 quota；未增加额度，未读取主用户的密钥或登录态。临时模型代理已停止。

本轮未修改线上 New API / Canvas 服务；真实调用的是现有生产模型网关，登录互通和服务端改造在本地验证。视频、音频只有目录与默认接入基础，未逐一生成验收。Codex 配置和客服模块仍是后续功能。

最终验收：

- Agent `bun run typecheck`、`bun run test`（52 项、520 assertions）、`bun run test:electron`（17 项）通过。
- `bun run desktop:preview` 构建 macOS arm64 应用、DMG、ZIP，通过完整 `codesign --verify --deep --strict`。
- `bun run test:platform --packaged …` 将完整应用复制到仓库外，配合真实本地 New API / Canvas / PostgreSQL 完成跨项目验收；后台表单还验证实际保存的 group ID 与能力值，并从真实点击“创作”触发自动登录，覆盖四页切换和进入画布编辑器后刷新。
- 原生打包 smoke 通过，包含原有 Office、PTY、浏览器权限、模型选择与推理滑块、真实流取消及正常退出。
- `hdiutil verify` 校验 DMG 通过。
- 新版主用户预览已重启，保留原对话、模型配置与权限，核对侧栏“创作”入口。
- New API `ab4864841`；Canvas `589b28a` + 导航完善 `46bc0a5`。Agent 实现在包含本文的提交中。

产物：

- 应用：`apps/desktop/release/mac-arm64/DLOWAPI Electron Preview.app`。
- DMG SHA-256：`b056d1f1a95ab6091ed606d8c3fec8a4aa3bfa55fb72dd90df59e598fa426922`。
- ZIP SHA-256：`2ffe9a0ae6d369c86f0e88e02acc19eea9b2061dc1446f129cd42c7e72367659`。
- 服务端 Linux amd64 二进制与 Canvas 网页包：忽略目录 `.local/platform-release/`。两项服务端交叉编译通过，尚未在目标 Linux 服务上运行。

日志为 `.local/platform-*.log`，真实生图的独立记录为 `.local/live-canvas-upstream-result.json`；截图为 `.local/platform-live-canvas.png`、`.local/platform-live-conversation.png` 和 `.local/platform-admin-capabilities.png`。没有远程发布或替换 `/Applications` 中的旧版。

## 发布配置

New API 与 Canvas 服务需同时配置相同、至少 32 字符的随机 `DLOW_CANVAS_EXCHANGE_SECRET`。它只进入服务环境，不填入公开配置、网页或仓库。

Canvas 另外设置 `DLOW_CANVAS_PUBLIC_URL`，与 New API `PlatformIntegration.canvas_url` 严格一致；其 `NEWAPI_BASE_URL` 指向同一个 DLOWAPI 服务。生产 Cookie 使用 `SESSION_SECURE=true`，SESSION_SECRET 与交换秘密分别生成。

先备份数据库和当前应用/网页版本，再发布两端后端及匹配的 Canvas 网页，设置分组能力和默认模型后验收。新增表为独立结构；回滚旧程序时保留这些表，不删除用户模型令牌、作品或既有账户表。

本机验证范围为 Apple Silicon macOS；Windows、Intel Mac、Android/iOS 未验收。Electron 预览使用 ad-hoc 签名，没有 Developer ID 公证或远程 Release 发布。
