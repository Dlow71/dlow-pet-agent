## Milestone 0 交付报告

### 1. 完成摘要

- 日期：2026-12-02；分支：`feat/pi-sdk-platform`，从本地 `main` 的 `279e0be3e44bd095077398793ebbf980029e6d6a` 创建。开始时工作区干净。
- 仅完成 M0：Runtime 主 bundle 外置 Pi SDK、TypeBox、jiti、Playwright；独立 staging 使用 `bun install --production --linker=hoisted --ignore-scripts` 装配生产依赖，再替换生成目录并保留 node-pty。Pi 包固定为 1.6.1，Playwright 固定为 1.65.1。
- 删除搜索工具替换 hack，Host 的 Worker 环境将 `code-tools`、随包 Node 依次放在 PATH 前部，并明确传递 `DLOW_PET_RESOURCE_DIR` 与 `PI_OFFLINE=1`。
- electron-builder 复制完整依赖树；包内自检覆盖 node-pty、Playwright、Pi coding-agent/agent-core/ai/tui、jiti、typebox。构建清理 PDB、source map 及非目标平台预编译目录；Electron 构建复制 PTY 时同样过滤，避免再次带入。
- 实测开发目录、独立搬迁目录、electron-builder 产物与其搬迁副本：随包 Node 22.22.0 通过 DefaultResourceLoader/jiti 加载外部 `.ts` 扩展，该扩展真实导入 TypeBox 与 Pi SDK、注册工具并读取真实文件；Pi grep/find 使用随包 rg/fd；QuickJS Worker/WASM 与图像缩放 Worker/WASM 均真实执行；私有 Runtime ping 成功。
- 已生成 Windows x64 原生 NSIS 未签名预览安装包。没有进入 M1，也未改动 Tauri 目录或历史保留分支。

### 2. 文件变更清单

- 新增：`scripts/prepare-runtime-dependencies.ts`（独立生产依赖装配、版本核对、PTY 保留、资源裁剪与生成目录替换）。
- 新增：`tests/pi-packaging.test.ts`（随包 Node、隔离 PATH、真实 SDK/扩展/Worker 和搬迁验证；支持通过 `DLOW_PI_PACKAGING_RESOURCES` 验证打包目录）。
- 新增：`tests/fixtures/pi-packaging-probe.mjs`（实际加载 `.ts` 扩展、读文件、执行搜索、QuickJS 与图像 Worker 的子进程探针）。
- 新增：`docs/milestones/m0-delivery-report.md`（本阶段实证报告）。
- 修改：`scripts/build-runtime.ts`（指定包 external、移除搜索工具替换、调用依赖装配；仅在构建时重定位现存旧深路径引用）。
- 修改：`scripts/build-electron.ts`（过滤 PTY 的 PDB、map、源码和非目标平台预编译目录）。
- 修改：`apps/desktop/electron/runtime.ts`（Worker PATH、资源目录和离线模式）。
- 修改：`scripts/desktop.ts`（整树 extraResources 与外置依赖存在性自检）。
- 修改：`scripts/prepare-licenses.ts`（优先遍历实际运行时树及嵌套依赖，保留声明目录，补入 Pi 主仓 MIT 许可）。
- 修改：`tests/runtime.test.ts`（便携夹具携带外置依赖树，保留真实 Office 产物及幂等验证）。
- 修改：`tests/workbench-design-ui-check.ts`（仅在剪贴板断言处接受 Windows CRLF，继续精确比较正文）。
- 删除：无。

### 3. 架构一致性自检

- [ ] 无 `../node_modules/@earendil-works/.../dist/` 深路径导入（M1+）：M0 不适用。保留 main 已有导入；构建仅将其重定位至随包树，不替换 SDK 实现。删除源码深路径引用仍属 M1。
- [ ] 无真实 `apiKey` 进入 Runtime 进程（M1+）：M0 不适用。Host Model Proxy 与凭据协议尚未实施；不得将本阶段解读为已完成密钥隔离。
- [ ] 无非 JSON 内容污染 Runtime stdout（M1+）：现有私有协议回归通过；第三方日志全局接管属于 M1，尚未实施。
- [x] 无假成功 / Mock 替代真实执行：新增专项不调用模型，也不伪造模型成功；扩展加载、文件读取、搜索、WASM、Worker 和 Runtime 启动均为真实执行。既有模型协议夹具仍仅用于测试。
- [x] 中英文 UI 翻译已同步：本阶段未新增或修改 UI 文案，无新增翻译键。
- [x] Host/Runtime/UI 数据所有权边界保持；未改写用户会话、SQLite、凭据或信任记录。
- [x] 遵守第 0 节止损规则：未实现自制包解析器、历史迁移器、OAuth、会话树 UI 或后续里程碑功能。

### 4. 真实命令与测试验证结果

本机：Windows x64，Bun 1.3.14，Electron 44.7.0。当前默认 Node 为 26.7.0；构建/回归使用 `.local/m0-toolchain` 中由既有随包 Node 和对应许可复制得到的 22.22.0，未修改系统 PATH。专项测试直接执行资源目录中的 Node。

| 命令 | 实测结果 | 原始日志 |
| --- | --- | --- |
| `bun run typecheck` | 退出码 0；前端、Electron、adapter、capabilities 全部通过 | `.local/m0-evidence/typecheck.log` |
| `bun run build` | 退出码 0；Runtime、Electron、前端生产构建通过；Vite `4253 modules transformed` | `.local/m0-evidence/build.log` |
| `bun test tests/pi-packaging.test.ts` | `2 pass / 0 fail / 52 expect() calls` | `.local/m0-evidence/pi-packaging.log` |
| `bun run test` | `54 pass / 0 fail / 571 expect() calls`，22 个文件 | `.local/m0-evidence/test.log` |
| `bun run test:electron` | `17 tests / 17 pass / 0 fail / 0 skipped` | `.local/m0-evidence/test-electron.log` |
| `bun run desktop:preview` | 退出码 0；electron-builder 26.17.0 完成 win32/x64 NSIS 与包内依赖自检 | `.local/m0-evidence/desktop-preview.log` |
| 对 `release/win-unpacked/resources/runtime` 设置 `DLOW_PI_PACKAGING_RESOURCES` 后运行同一专项 | `2 pass / 0 fail / 52 expect() calls`；产物目录及搬迁副本均通过 | `.local/m0-evidence/pi-packaging-packaged.log` |
| `git diff --check` | 通过；Tauri 路径 diff 为空 | Git 最终核验 |

专项中的 Node 子进程额外使用 `node:assert/strict` 验证扩展真实注册/调用、包解析位置、rg/fd 版本和路径、实际搜索结果、QuickJS Worker 数量、图像 Worker 输出尺寸等；这些断言不计入 Bun 的 52 次 matcher 计数。

构建与资源实测摘要（`.local/m0-evidence/metrics.json`）：

- Runtime 主文件：1,751,092 字节；生产依赖普通文件合计：110,874,807 字节（105.74 MiB），12,169 个文件。
- PDB：0；非目标平台预编译目录：0；许可索引：925 项，其中 124 项来自实际运行时树。
- 安装包：`apps/desktop/release/DLOWAPI Electron Preview-0.4.0-win-x64.exe`，357,601,808 字节。
- 安装包 SHA-256：`0cb30bbee32e3df56a3ee9b10931e6a4f2e322999b0c4fe1e0cae7c624ac1c05`。

### 5. 遇到的偏差、风险与待总架构师拍板项

- 无需裁决的底层 SDK 冲突。为保持 M0 边界，现存旧深路径引用仅由 esbuild 重定位到 `./node_modules/`；未提前替换会话内核或退回其他 SDK 实现。
- 首轮全量测试发现便携夹具缺少新的依赖树，以及现有 Windows 剪贴板 CRLF/LF 比较失败。已作上述最小测试适配，最终完整重跑全绿；未修改 UI 行为。
- Pi 发布的部分工作区包缺少主仓 MIT 文件，许可装配复用了仓库既有 `assets/licenses/Pi-LICENSE.txt`，并保留第三方声明目录。
- M0 仅验证 MCP 模块和工厂可加载；MCP 连接/工具发现/调用的端到端集成仍属 M2。应用侧扩展生命周期、Host Model Proxy、密钥隔离及 stdout 全局防护仍属后续阶段。
- 已验证 Windows x64 构建和打包资源执行；未执行安装向导、签名发布、安装后窗口全链路验收，也未在 macOS/Linux 实测。Vite 原有大 chunk 提示仍存在，构建退出码为 0。
- 当前阶段止于 M0，等待总架构师审核后再推进。
