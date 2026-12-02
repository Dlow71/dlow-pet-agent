## Milestone 1–3 联合交付报告

交付日期：2026-12-02。分支：`feat/pi-sdk-platform`。基线为已审核的 M0 提交 `13f2e9bcfe575d62a01b4e19b594dae6ff9a2185`。

M1、M2、M3 均按“本阶段全部门禁通过 → 独立提交 → 核验工作区干净”顺序完成。M3 交付时，M0 之后恰好 3 个阶段提交。总架构师随后完成全面审计（9.5/10）并授权 M4；本报告作为历史阶段证据随 M4 提交归档，最新终验见 [M4 报告](m4-final-report.md)。

### 1. 阶段提交总览

| 阶段 | 完整 Commit SHA | 交付内容 |
| --- | --- | --- |
| M1 | `9adc0c1ef25d9e63fbe7546f614567c91e73cb85` | Host Model Proxy、Pi AgentSession/ModelRuntime、原生 JSONL 会话内核、stdout 防污染 |
| M2 | `bf1a9ee9065fbcf0ff030661dd871ffe131b5d9e` | Extension UI 双向桥接、Slash/Steer/FollowUp、原生 MCP/Codemode/Tool Search、项目信任 |
| M3 | `05ff036636058a2a20279d063d7f442e6044c175` | 安全 Tarball 安装器、插件广场、离线精选包、Plan Mode/Git Checkpoint |

提交记录分别为：

```text
完成 M1：Host 模型代理与 Pi 原生会话内核
完成 M2：扩展界面桥接、原生 MCP 与项目信任
完成 M3：安全插件广场与规划、代码快照标杆包
```

M3 精确暂存 27 个文件；提交后 `git status --porcelain` 为空，暂存区为空。按“三阶段提交完成后落盘报告”的指令，本报告随后创建；当时没有为报告新增第四个提交，现纳入 M4 的文档收口提交。

### 2. 核心架构红线自检（全量核验）

- [x] 全仓源码零 `@earendil-works/.../dist/` 深路径引用，`external-pi-legacy-paths` 已删除；构建直接使用 Pi 公共导出。
- [x] 主对话、TemporaryChat、Compaction 均经 Host Model Proxy；测试验证真实 Host 凭据不进入 Runtime stdin、会话持久化或模型上下文，用户粘贴凭据及上游回显会脱敏。Runtime 仅持有临时代理令牌。
- [x] `server.ts` 在动态导入 SDK 和扩展前接管 `process.stdout.write`、`console.log/info/debug`；外部扩展 stdout 噪声专项通过。
- [x] `PI_CODING_AGENT_DIR` 和资源加载目录固定为 `dataDir/pi-agent`，原生 MCP 配置和 ProjectTrustStore 也使用该目录。
- [x] MCP `direct`、`deferred`、`codemode` 三种模式均通过真实 stdio MCP 服务端、实际工具调用和结果回传测试；Codemode 使用真实 QuickJS/WASM 执行链路。
- [x] 安装器专项清空 npm/git 所在 PATH，真实验证搜索、Tarball 下载、SHA、标准包注册、热加载、工具/命令调用、技能/提示词过滤、更新、禁用和卸载；13 类安全负面输入全部拒绝且正式包目录、SQLite 安装记录无残留。
- [x] `dlow-plan-mode`、`dlow-git-checkpoint` 从实际构建的离线 `.tgz` 经标准安装通道加载；没有 Host 特殊注册、包名白名单执行入口或特权分支。
- [x] 广场、分类、兼容级别、权限摘要、安装进度和安装错误的中英文翻译同步；真实 Renderer 测试覆盖英文、中文、窄屏、中文失败提示和提示词填入聊天草稿。新增广场直接引用的翻译键缺失数为 0。

Host 保持 SQLite、信任、凭据、插件元数据的写入所有权；Runtime 保持会话 JSONL 写入所有权。旧 `.json` 仅作只读回退，继续旧对话时不会改写原文件。未修改 `src-tauri/` 或历史分支。

静态审计和 SHA 证据：[architecture-audit.log](F:/other-project/dlow-pet-agent/.local/m3-evidence/architecture-audit.log)。

### 3. 各里程碑关键文件变更摘要

#### M1

- [Host 模型代理](F:/other-project/dlow-pet-agent/apps/desktop/electron/model-proxy.ts)：三协议流式代理、临时令牌、上游取消、路由清理与凭据脱敏；Host 在发送 Runtime 请求前剥离真实凭据。
- [Runtime 控制器](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/runtime-controller.ts)：改用 `createAgentSession`、`ModelRuntime`、`DefaultResourceLoader`；保留 Office、浏览器、Computer Use、提醒、子代理、技能、预算和路径策略，通过 InlineExtension 注册。
- [协议入口](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/server.ts)、[会话存储](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/session-store.ts)、[会话只读投影](F:/other-project/dlow-pet-agent/packages/contracts/src/session-projection.ts)：1:1 `sessions/<id>.jsonl`、原生恢复/压缩/分叉/导航，旧 JSON 字节不变。
- [TemporaryChat](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/temporary-chat.ts)：复用安全代理及 SDK 上下文转换，继承压缩摘要，保持独立取消与临时状态。
- [Runtime 构建](F:/other-project/dlow-pet-agent/scripts/build-runtime.ts)：移除临时深导入插件，使用 ESM 分块和外置 Pi 依赖。

#### M2

- [Runtime UI 桥](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/extension-ui-bridge.ts)：confirm/select/input/editor 双向请求；timeout、AbortSignal、取消和退出清理；Widget、状态、Toast、标题、编辑器文本桥接；终端组件安全降级并诊断。
- [原生资源平台](F:/other-project/dlow-pet-agent/packages/agent-adapter/src/platform-resources.ts)：使用公共 `createMcpExtension`、`createCodemodeExtension`、`createToolSearchExtension`；透传原生 MCP 管理命令和 OAuth openUrl；统一列出扩展、技能、提示词命令。
- [Host](F:/other-project/dlow-pet-agent/apps/desktop/electron/host.ts)、[Worker](F:/other-project/dlow-pet-agent/apps/desktop/electron/runtime.ts)：UI 响应和任务取消绕过串行等待，避免弹窗死锁；原生资源 reload、MCP 管理、项目信任接入。
- [项目信任](F:/other-project/dlow-pet-agent/apps/desktop/electron/project-trust.ts)、[MCP 配置](F:/other-project/dlow-pet-agent/apps/desktop/electron/mcp-config.ts)：Host 使用 SDK `ProjectTrustStore`，持久化信任/拒绝与审计；支持 stdio/HTTP、配置导入、工具暴露模式、启停及原生授权操作。
- [桌面扩展 UI](F:/other-project/dlow-pet-agent/apps/desktop/src/components/extension-ui.tsx)、[MCP 管理](F:/other-project/dlow-pet-agent/apps/desktop/src/components/mcp-panel.tsx)、[聊天工作台](F:/other-project/dlow-pet-agent/apps/desktop/src/app.tsx)：弹窗/Widget/状态/Toast、动态 Slash、Steer/FollowUp、编辑器同步、中英翻译。

#### M3

- [安全归档模块](F:/other-project/dlow-pet-agent/apps/desktop/electron/package-archive.ts)：纯 Node/JS TAR+gzip、SHA-256/SHA-512；20 MiB 压缩、50 MiB 展开、2000 条目上限；先完成所有路径/类型校验再写磁盘。
- [Host 插件引擎](F:/other-project/dlow-pet-agent/apps/desktop/electron/marketplace.ts)：内置/远端精选目录与缓存、npm `keywords:pi-package` 搜索、folder/tgz/npm 导入、原子发布安装目录、SQLite 元数据和 `settings.json` 注册、资源过滤、更新、卸载。禁止生命周期脚本和包自带的包管理器配置；外部依赖仅委托本机 Bun/npm。
- [插件广场](F:/other-project/dlow-pet-agent/apps/desktop/src/components/marketplace-panel.tsx)：侧栏一级入口，发现/已安装/MCP/技能与提示词四区；分类、搜索、安装确认、进度、兼容和权限摘要、资源开关、更新日志、诊断及中英文错误提示。
- [离线包构建](F:/other-project/dlow-pet-agent/scripts/prepare-marketplace.ts)、[精选源目录](F:/other-project/dlow-pet-agent/assets/marketplace/curated.json)：生成真实 `.tgz` 与 SHA 至 `apps/desktop/resources/marketplace/`，随原生安装包复制。
- [Plan Mode](F:/other-project/dlow-pet-agent/packages/builtin-packages/dlow-plan-mode/index.js)：`/plan`、只读工具白名单、结构化计划、select/confirm 审批、Widget/状态、会话状态恢复。
- [Git Checkpoint](F:/other-project/dlow-pet-agent/packages/builtin-packages/dlow-git-checkpoint/index.js)：每轮首次代码修改前创建真实 Git 树；临时索引、`hash-object --no-filters` 保留原始字节；`/checkpoints`、`/rollback` 选择和确认，恢复前再保存安全快照，保护 HEAD/用户暂存区及忽略文件。
- [Host 存储](F:/other-project/dlow-pet-agent/apps/desktop/electron/store.ts)：schema 升至 4，新增安装记录表，旧库升级前保留含 WAL 状态的备份。Runtime 技能合并保留经过原生资源过滤的已安装包技能。

### 4. 最终全量实证命令与结果

执行环境：Windows x64、Bun 1.3.14、固定 Node 22.22.0、Pi SDK 1.6.1、Electron 44.7.0。通用命令均经明确的 Git Bash 入口执行；构建时将项目 `.local/m0-toolchain` 放在 PATH 首位，未使用系统 Node 26 打包。

| 命令/门禁 | M1 | M2 | M3 最终源码 |
| --- | --- | --- | --- |
| `bun run typecheck` | 退出 0 | 退出 0 | 退出 0 |
| `bun run build` | 退出 0 | 退出 0 | 退出 0 |
| 阶段专项 | 8 pass / 0 fail / 63 assertions | 5 pass / 0 fail / 23 assertions | 3 pass / 0 fail；另有原生夹具内部 Node assert |
| `bun run test` | 62 pass / 0 fail / 625 assertions，24 files，106.42s | 67 pass / 0 fail / 648 assertions，27 files，106.45s | 70 pass / 0 fail / 652 assertions，30 files，130.97s |
| `bun run test:electron` | 17 pass / 0 fail | 17 pass / 0 fail | 17 pass / 0 fail，4473.7289ms |
| `git diff --check` | 退出 0 | 退出 0 | 退出 0；暂存后也通过 |
| `bun run desktop:preview` | 最终联合交付构建覆盖 | 最终联合交付构建覆盖 | 退出 0，生成 Windows x64 NSIS Preview |
| `bun run test:electron:smoke` | 未运行 | 未运行 | 按阶段范围留待 M4 |

阶段专项命令：

```text
M1: bun test tests/model-proxy.test.ts tests/pi-session-migration.test.ts
M2: bun test tests/extension-bridge.test.ts tests/mcp-integration.test.ts tests/project-trust.test.ts
M3: bun test tests/marketplace-installer.test.ts tests/builtin-packages.test.ts tests/marketplace-ui.test.ts
```

M3 最终专项输出：

```text
(pass) offline standard packages enforce plan approval and restore real Git snapshots while preserving HEAD and index [4068.30ms]
(pass) zero npm/git registry install, real hot reload, granular resources, update, disable and uninstall; malicious archives leave no residue [1650.78ms]
(pass) marketplace renderer exposes four sections, consent, granular controls and bilingual responsive layouts [2353.83ms]
3 pass / 0 fail / 4 expect() calls
Ran 3 tests across 3 files. [8.90s]
```

三个专项使用真实本机 Renderer 或随包 Node 上的 Host、SQLite、独立 Runtime。模型上游使用明确的本地 HTTP SSE 测试供应商；工具实际写文件、MCP 实际通信、Git 实际生成和恢复对象，未替换生产执行链路为假成功。

M3 安装器负面输入逐项结果均为拒绝，且每次检查正式包目录为空、安装记录为空：

1. `package/../evil.js` 路径穿越。
2. TAR 符号链接。
3. TAR 硬链接。
4. SHA 篡改。
5. 合法 TAR 内的高压缩率超限内容。
6. 损坏的 `package.json`。
7. 缺少 Pi manifest。
8. 超过 2000 条目的归档。
9. `.node` 原生模块。
10. 存在外部依赖、但本机 PATH 无 npm/Bun。
11. Windows 驱动器/冒号路径。
12. 双斜杠空路径段。
13. 文件与子目录路径冲突。

正向附加验证包括：宿主依赖不触发包管理器、postinstall 哨兵未执行、glob 资源声明、每条 extension/skill/prompt 的过滤、本地文件夹和带 SHA 的 tgz 导入、更新后旧目录清理、远端精选索引与包缓存离线回退。Plan/Git 专项还验证了重载/进程重启后的规划状态、审批前写入被阻止、审批后真实写入、CRLF 在 `.gitattributes` 存在时逐字节恢复，以及回滚前内容可从安全快照取回。

线上只读探测：npm 关键词搜索 HTTP 200、版本元信息 HTTP 200，实际读取到 SHA-512 integrity 和 HTTPS tarball 地址，未安装或执行该社区包。证据：[npm-live-readonly.json](F:/other-project/dlow-pet-agent/.local/m3-evidence/npm-live-readonly.json)。

真实离线归档校验值（源码资源与最终安装包的 runtime 资源一致）：

| 包 | SHA-256 |
| --- | --- |
| `dlow-plan-mode@1.0.0` | `df23a02d3ec4df426457f1e27d06b83ad267c78f6a46713b1d96a2adead12cd8` |
| `dlow-git-checkpoint@1.0.0` | `6091bc2d380d972ad2edfc596979239ff104f11cb843eea2002bc8d6a44ef9be` |

本机构建产物：[DLOWAPI Electron Preview-0.4.0-win-x64.exe](<F:/other-project/dlow-pet-agent/apps/desktop/release/DLOWAPI Electron Preview-0.4.0-win-x64.exe>)，357,655,810 字节，未签名 Preview。

```text
SHA-256: 37aae240cfa531b6ed9d2b7c63719f52ad00e687c371617f4dafd9a2c72c46ef
```

仅完成构建及静态资源校验，没有安装、启动该安装产物或部署。产物证据：[native-artifact.json](F:/other-project/dlow-pet-agent/.local/m3-evidence/native-artifact.json)。

原始日志：

- M1：[全量测试](F:/other-project/dlow-pet-agent/.local/m1-evidence/test.log)、[专项](F:/other-project/dlow-pet-agent/.local/m1-evidence/specialized-tests.log)、[Electron](F:/other-project/dlow-pet-agent/.local/m1-evidence/test-electron.log)。
- M2：[全量测试](F:/other-project/dlow-pet-agent/.local/m2-evidence/test.log)、[专项](F:/other-project/dlow-pet-agent/.local/m2-evidence/specialized-tests.log)、[Electron](F:/other-project/dlow-pet-agent/.local/m2-evidence/test-electron.log)。
- M3：[类型检查](F:/other-project/dlow-pet-agent/.local/m3-evidence/typecheck.log)、[构建](F:/other-project/dlow-pet-agent/.local/m3-evidence/build.log)、[专项](F:/other-project/dlow-pet-agent/.local/m3-evidence/specialized-tests.log)、[全量测试](F:/other-project/dlow-pet-agent/.local/m3-evidence/test.log)、[Electron](F:/other-project/dlow-pet-agent/.local/m3-evidence/test-electron.log)、[原生构建](F:/other-project/dlow-pet-agent/.local/m3-evidence/native-release-build.log)、[提交记录](F:/other-project/dlow-pet-agent/.local/m3-evidence/commits.log)、[提交后空工作区](F:/other-project/dlow-pet-agent/.local/m3-evidence/post-commit-status.log)。
- Renderer 截图：[英文](F:/other-project/dlow-pet-agent/.local/m3-evidence/marketplace-en.png)、[中文窄屏](F:/other-project/dlow-pet-agent/.local/m3-evidence/marketplace-zh-narrow.png)。

### 5. 偏差、风险、未验证边界与待总架构师审计项

1. 严格采用第 0 节裁剪：交付两个 P0 标杆包；`dlow-goal-loop`、复杂分支树 UI 留作 P1，没有提前进入 M4。
2. 没有递归 npm 依赖解析器。无开发工具时只安装自包含/宿主依赖包；外部依赖委托本机 Bun/npm 的 `--ignore-scripts` 路径，没有工具链则明确拒绝。该可选的外部依赖联网安装分支尚未做真实第三方依赖下载验收；本轮已验证无工具链拒绝及两个标准包零工具链安装。原生模块、可选原生依赖和包管理器配置不予安装。
3. 桌面兼容级别和权限摘要来自静态扫描，不能充当操作系统沙箱。安装前明确请求执行账户权限 JavaScript 的授权；真实 Key 的验证范围是 Host→Runtime 协议、环境、日志/会话和模型请求的生产路径。第三方扩展应按可信代码审计。
4. `ExtensionUIContext` 中终端专属组件/主题/编辑器替换安全降级并给出诊断；标准弹窗、Widget、状态栏、Toast 双向链路已验证。扩展命令主动创建/切换 Host 会话时，目前返回取消并诊断，避免破坏 Host 会话 ID 与索引所有权；Host 自身原生 fork/navigate RPC 已完成。
5. MCP 三模式已用真实 stdio 夹具验证；OAuth 复用 SDK，没有自研协议。本轮没有针对真实第三方 OAuth 提供方、生产 HTTP MCP 服务和付费模型账号进行上线验收。
6. Git Checkpoint 的运行需要本机 Git；安装本身不需要 Git。恢复拒绝链接、非普通文件及子模块；包括未忽略的未跟踪文件，保留忽略文件。每次恢复前都保存安全快照；快照保留策略与大量文件/大仓库性能仍待后续打磨。
7. M1–M3 交付时，本机 Windows x64 已完成类型检查、行为测试、Electron 测试和未签名 NSIS 构建。原生烟测与打包后插件/MCP 综合验证随后在 M4 补齐，见 M4 报告；macOS/Linux、其他 CPU 架构、签名/公证仍未验证。
8. 重复构建期间曾出现 Windows 目录替换 `EPERM`；未发现本任务遗留 Node 进程，重试后最终完整门禁和原生构建成功。没有使用恢复、重置、清理或覆盖用户代码的操作处理该失败。
9. 构建存在既有 Vite 大分块提示；原生打包提示缺少其他平台的可选 keyring 二进制。最终本机门禁全绿，未将这些提示描述为已验证的跨平台支持。
10. 本报告按要求在三个阶段提交之后生成，随后纳入 M4 归档；M1–M3 没有额外文档提交、推送、发布或部署。

总架构师已审核本报告对应代码；Git 非仓库处理、旧包命名/资源兼容与模型错误诊断三个审计项在 M4 修复并补回归。历史测试输出与阶段提交 SHA 保留在本报告，最终交付边界以 M4 报告为准。
