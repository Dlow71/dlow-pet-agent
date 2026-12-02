# M4 终验与竞赛准备总报告

交付日期：2026-12-02。分支：`feat/pi-sdk-platform`。验证环境：Windows x64（10.0.26200）、Bun 1.3.14、独立 Node 22.22.0、Electron 44.7.0、Pi SDK 1.6.1。

**结论：三个审计隐患已修复并补回归；分类工具卡片、轻量消息 Fork 和真实引擎安全状态已交付；全部指定门禁、NSIS 构建、仓库外打包 Runtime 与完整程序实测通过。** 等待总架构师最终代码审计及发行决策。本轮没有推送、合并、发布或部署。

## 1. 阶段提交总览

| 阶段 | Commit | 内容 |
| --- | --- | --- |
| M0 | `13f2e9bcfe575d62a01b4e19b594dae6ff9a2185` | Runtime 依赖外置与原生打包基座 |
| M1 | `9adc0c1ef25d9e63fbe7546f614567c91e73cb85` | Host Model Proxy、AgentSession、JSONL 与 stdout 隔离 |
| M2 | `bf1a9ee9065fbcf0ff030661dd871ffe131b5d9e` | Extension UI、MCP/Codemode/Tool Search、项目信任 |
| M3 | `05ff036636058a2a20279d063d7f442e6044c175` | 安全插件广场与两个标准离线 Pi Package |
| M4 | 本报告所在提交；完整 SHA 见最终交付回复及 `git log -1 --format=%H` | 审计清零、展示打磨、全链路终验及文档归档 |

M1–M3 保持三个独立阶段提交。此前未提交的 [联合报告](m1-m3-delivery-report.md) 随 M4 归档，并明确区分历史阶段状态与最新终验。

## 2. 核心架构红线自检

- [x] 源码零 Pi `dist/` 深路径导入；`external-pi-legacy-paths` 保持删除，新增功能只使用公共 SDK 导出。
- [x] Host 独占 SQLite、凭据、安装元数据与信任决策；Runtime 独占 JSONL，UI 通过现有 IPC 调用，不取得数据库或执行能力。
- [x] 主对话、TemporaryChat、Compaction 和协作助手继续经过 Host Model Proxy；回归覆盖 Runtime 输入/持久化、粘贴凭据及上游回显脱敏。Runtime 仅接收代理令牌。
- [x] 上游失败正文只保留最多 4096 字节；仅解析 JSON Content-Type 中的字符串 `error.message` / `message`，先全量脱敏再截断到 300 字符，不转发上游响应头。HTML、错误结构、截断 JSON 保持通用诊断。
- [x] `server.ts` 在动态导入 SDK 前接管 stdout/console；外部扩展打印噪声回归通过。
- [x] `agentDir = dataDir/pi-agent` 保持隔离；未使用或污染默认 `~/.pi/agent`。
- [x] MCP 三模式通过实际 stdio 子进程；Codemode 通过真实 SDK/QuickJS/WASM 管线；最终打包程序另行实际调用 MCP，收到 `actual sum=42`。
- [x] Tarball SHA、大小/文件数、路径、链接、原生模块、配置和生命周期脚本限制保留；13 类原有恶意输入回归全部通过，无安装目录/SQLite 残留。
- [x] 两个标杆包继续通过标准 `.tgz` → SHA → 解包 → settings 注册 → Runtime 热加载流程；安装期间清空 npm/git PATH，无包名特权分支。
- [x] 新增界面与错误提示同步中英文，桌面/390px 窄屏行为回归与截图检查通过。
- [x] `src-tauri/` 与历史保留分支未变；没有递归 npm 解析器、OAuth 重写、复杂树图或 `dlow-goal-loop` 范围扩张。M4 新实现没有 TODO 占位或假成功路径。

静态架构与产物核验：[architecture-and-artifacts.log](F:/other-project/dlow-pet-agent/.local/m4-evidence/architecture-and-artifacts.log)。

## 3. 核心变更与专项实证

### 审计问题清零

| 问题 | 最终行为 | 回归证据 |
| --- | --- | --- |
| Git Checkpoint 阻塞非仓库 | `tryRootAt(cwd)` 检测不到仓库时放行 write/edit/bash/powershell；`/checkpoints`、`/rollback` 在非仓库和无快照时通知，不抛错、不弹空列表 | `git-checkpoint-edge.test.ts`；真实离线包 Host/Runtime 探针；原生窗口个人目录命令 |
| 特殊文件使快照不可用 | 链接、子模块、特殊文件被明确排除并告警，快照保存排除清单；不完整快照禁止恢复，恢复前发现特殊文件也在任何工作区写入前停止 | 实际硬链接回归；原有 Git 原始字节/CRLF、忽略文件、HEAD/index、安全恢复前快照回归 |
| 旧包依赖与约定资源不兼容 | 补齐五个旧宿主命名；无 `pi` 字段时探测 extensions/skills/prompts；显式无效 `pi` 或没有任何可加载资源仍拒绝 | 清空开发工具 PATH 后，实际导入全部旧命名并加载命令/技能/提示词；包检查专项 |
| CDN 跳转不可用 | `redirect: manual`，共享 30 秒时限，最多 3 跳，每跳通过 `url()`；禁止凭据、非 HTTPS 远端和 HTTPS 降级 | 三跳成功、第四跳拒绝、凭据/HTTP/loopback 降级/file 目标在 fetch 前拒绝 |
| 模型失败无诊断 | 受限 JSON 错误提取、重复密钥全量替换、300 字符截断；非 JSON 不暴露正文或响应头 | 三协议成功流与取消回归；JSON/HTML/非字符串/坏 JSON/超大 JSON/不结束上游专项 |

原有“没有 pi”负面夹具原本也带合法 skills/prompts 目录；按新官方兼容要求，此种包应当被接受。负面夹具已改成“无 pi 且无约定资源”，仍保留全部 13 类拦截断言，并新增合法约定包的实际热加载正例。

Windows 产品默认命令工具为 PowerShell。离线包探针验证实际 write + PowerShell；边界回归另执行真实 Git Bash 并验证 bash 钩子直接放行。没有把 Windows 默认工具名称虚构成 bash。

核心文件：`packages/builtin-packages/dlow-git-checkpoint/index.js`、`apps/desktop/electron/marketplace.ts`、`apps/desktop/electron/model-proxy.ts`。两个离线包已重新生成，开发资源与最终打包资源的摘要一致。

### 竞赛展示打磨

- **分类工具卡片**：编码、Office、浏览器、Canvas、MCP、Codemode、协作子代理、第三方扩展。Runtime 读取 SDK 工具来源，MCP 显示 server，扩展显示包名/扩展文件；Codemode 单独保存经令牌脱敏并限长的脚本，可折叠查看脚本与输出。原有执行状态、耗时、失败与中断信息保留。
- **消息 Fork**：Runtime 在 Pi 原生消息追加后解析 entry ID，Host 生成新会话 ID、维护索引和项目绑定并切换会话；按钮直接调用 `session_fork`。运行中禁用；原 JSONL 不被改写。旧显示投影按当前分支顺序与精确内容补齐节点，无法核实原生节点的旧消息不显示按钮。
- **引擎安全状态**：使用 SDK 公共 `VERSION`、实际 ResourceLoader 扩展数、工具注册表、原生 MCP 状态与 Host 代理路由状态；未加载时显示未知/尚未加载。主动刷新复用 `mcp_status`，不在打开应用时启动 Runtime；运行中禁用刷新。
- **双语与布局**：中英文、来源徽章、Codemode 折叠、Fork 参数、繁忙禁用、引擎数量和窄屏浮层边界均有 Renderer 回归。已修复 390px 窄窗的浮层越界。

核心文件：`tool-progress.tsx/css`、`conversation-messages.tsx`、`tool-observability.ts`、`platform-resources.ts`、`runtime-controller.ts`、`session-projection.ts`、HostSnapshot 合同及双语表。

截图：[英文分类与脚本](F:/other-project/dlow-pet-agent/.local/m4-evidence/tool-categories-en.png)、[中文窄屏](F:/other-project/dlow-pet-agent/.local/m4-evidence/tool-categories-zh-narrow.png)、[真实 Electron 引擎与 Fork](F:/other-project/dlow-pet-agent/.local/m4-evidence/native-engine-and-fork.png)。前两张使用明确的 Renderer 数据夹具；第三张来自实际 Host/Runtime。

## 4. 最终全量实证命令与结果

按照指定顺序执行，任一步失败都会停止后续命令。以下为最终运行结果，耗时取自本机门禁日志。

| 顺序 | 命令 | 最终结果 | 耗时 |
| --- | --- | --- | --- |
| 1 | `bun run typecheck` | PASS，四个 TypeScript 检查范围全部通过 | 9 秒 |
| 2 | `bun run build` | PASS，Runtime、Electron 和生产 UI 全部构建 | 29 秒 |
| 3 | `bun run test` | **76 pass / 0 fail，729 assertions，33 files** | 120.43 秒 |
| 4 | `bun run test:electron` | **17 pass / 0 fail / 0 skipped / 0 todo** | 4.41 秒 |
| 5 | `bun run test:electron:smoke` | PASS，真实 Electron 窗口与 23 项链路检查 | 9 秒 |
| 6 | `bun run desktop:preview` | PASS，Windows x64 未签名 NSIS | 96 秒 |
| 7 | `bun scripts/verify-packaged-runtime.ts` | PASS，实际 win-unpacked/resources/runtime 复制到仓库外后验证 | 16 秒 |
| 8 | `bun run test:electron:smoke --packaged "apps/desktop/release/win-unpacked/DLOWAPI Electron Preview.exe"` | PASS，完整打包程序复制到仓库外运行，23 项检查 | 17 秒 |
| 9 | `git diff --check` | PASS | — |

关键原始输出：

```text
76 pass
0 fail
729 expect() calls
Ran 76 tests across 33 files. [120.43s]

# tests 17
# pass 17
# fail 0
# skipped 0
# todo 0

Non-Git standard package verified: actual write/bash and bilingual checkpoints/rollback notifications, no empty dialogs; empty Git repository commands are friendly
Offline Pi packages verified: plan blocks writes, persists/reloads, select+confirm approval, real checkpoint/rollback, safety snapshot, original HEAD/index and ignored files preserved
{"passed":true,"packaged":true,...}
```

打包程序的 23 项检查覆盖：真实窗口、两个离线包 SHA 安装/热加载、个人非 Git 目录命令提示、消息按钮 Fork 且原 JSONL 不变、真实 stdio MCP 返回 42、真实引擎数量与代理状态、退出后 Runtime/MCP PID 均结束，以及原有模型控件、沙箱 preload、IPC 白名单、持久提醒、Office 产物/预览、请求去重、流取消、随包浏览器及权限恢复、繁忙保护、真实 PTY、Computer Use 可用性检测、隔离网页、侧栏状态保留、手动更新和正常退出。

最终门禁目录：[.local/m4-evidence](F:/other-project/dlow-pet-agent/.local/m4-evidence)。其中 `01`–`08` 各阶段日志、`gates.tsv`、截图及架构摘要完整保留。`08-packaged-window-attempt1-enospc.log` 保留首次复制失败证据。

### 最终 Windows x64 产物

- 安装程序：[DLOWAPI Electron Preview-0.4.0-win-x64.exe](<F:/other-project/dlow-pet-agent/apps/desktop/release/DLOWAPI Electron Preview-0.4.0-win-x64.exe>)
- 字节数：`357658914`。
- SHA-256：`48cb5f5ef15c3180c4eafc579d30993adc92f574a721dc7d67c8910d030fc235`。
- 同构打包程序：`apps/desktop/release/win-unpacked/DLOWAPI Electron Preview.exe`。
- Plan Mode `.tgz` SHA-256：`df23a02d3ec4df426457f1e27d06b83ad267c78f6a46713b1d96a2adead12cd8`。
- Git Checkpoint `.tgz` SHA-256：`b82a865eeb950347cc669a25839f60d8bbf414ccea943303d435b7805e2c730a`。

## 5. 偏差、风险、未验证边界与审计项

1. **临时空间问题已处理**：完整程序首次向 C 盘临时目录复制时 ENOSPC，测试未进入程序启动。保留失败日志后，仅对重跑进程把 TEMP/TMP 指向 F 盘独立目录，最终完整烟测通过；未更改系统环境或清理用户文件。打包 Runtime 的独立复制验证此前已通过。
2. **验证层级**：本轮构建 NSIS，并对其 `win-unpacked` 同构打包目录及仓库外完整副本运行测试；未执行系统级安装/卸载，也未验证干净 Windows 虚拟机。不得将此报告解释为干净机器安装认证。
3. **平台与发行**：仅本机 Windows x64 已验证。macOS/Linux、其他架构、正式 Authenticode/Apple 签名、公证、自动升级和 CI 远程发布未验证。本地预览包未签名，未合并/推送/发布。
4. **网络与账号**：M4 模型协议回归使用真实本地 HTTP/SSE 夹具、实际代理与 Pi 执行；没有新增付费生产模型调用。MCP 使用真实 stdio 进程，生产 HTTP/OAuth 提供方未作上线验收。重定向安全矩阵使用受控 fetch 夹具，不宣称已验证所有公共 CDN。
5. **插件边界**：无开发工具时安装自包含/宿主依赖包；任意第三方依赖联网安装、任意社区包及终端专属界面兼容不在本轮实测范围。静态权限摘要不构成系统沙箱。Git 快照使用需要本机 Git；特殊条目会造成明确标记的部分快照，禁止安全性未知的恢复。大仓库性能和快照保留策略未扩大验证。
6. **P1 止损**：只交付轻量 Fork，无复杂分支树；`dlow-goal-loop` 不阻塞本轮。既有 Vite 大分块提示和非本平台可选 keyring 二进制提示仍存在，不影响本机最终门禁。
7. **既有文件保护与归档**：修改前备份并逐文件核验 455 个文件，目录为 `.local/m4-backup`。既有 `docs/ui-redesign-prototype.html` 在执行期间被外部修改；本轮未编辑该原型，初始版与最终版均有校验副本，提交按其当前内容原样归档，不把此静态原型列为生产实现或验收证据。最终原型 SHA-256 为 `7052a8b1740cfc1b3c22c6a06f8f14b5afd6b6c4c025884f74fc1cb5ccc1186c`。
8. **最终审计重点**：请复核部分快照的恢复拒绝策略、逐跳 URL 校验、错误响应的字节/字符边界、消息 entry ID 映射与 Fork 不改原会话、引擎状态的实际数据来源。README 与 PROJECT_STATUS 已同步实现范围和平台边界；本报告与历史联合报告随同一 M4 提交收口。
