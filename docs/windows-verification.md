# Windows 与 macOS 共用源码验证

日期：2026-11-30 至 2026-12-01（北京时间）。版本：0.3.0 开发预览。

## 实现范围

同一仓库保留 Tauri 2 / Rust 宿主、React 界面和 Pi / Node 执行引擎；没有复制业务实现。平台差异收敛在进程环境、生命周期、压缩包准备、电脑控制桥接和安装产物中。

- Windows 使用 MSVC 构建 NSIS 安装程序，包含 Node 22.22.0、固定 Chromium、rg/fd、文件处理库和 WebView2 离线安装器。
- Windows Worker 保留必要系统环境；Job Object 只管理本产品启动的 Worker 与后代，关闭或崩溃时回收，不管理已运行的官方服务或用户浏览器。
- Windows ZIP 解压使用系统 `tar.exe`；测试使用平台对应命令及 junction，等待子进程真正关闭后再回收临时文件。
- Tauri 的 Windows 资源路径带 `\\?\` 前缀，Node 22 直接使用它作为主脚本参数会报 `EISDIR` 并退出。宿主在 Worker 进程边界通过 `dunce::simplified` 转为兼容路径，涵盖 Runtime、Computer Use、资源 PATH 与工作目录；Rust 集成测试使用真实 canonicalize 路径复现并覆盖此问题。
- Windows Computer Use 通过 MCP 连接已安装的官方 Codex `cua-repl` / `node_repl` / `@oai/sky`，校验固定安装目录，保留官方操作说明及每次任务授权；不分发官方二进制、不传模型密钥。
- macOS 保留原有社区适配器与 Unix 进程身份检查；两平台共用工具 schema、图片块、任务权限及 UI。中英文界面使用平台适合的凭据库文案与快捷键。
- Windows / macOS 更新入口共用签名机制；多个平台签名合并到一个 `latest.json`，拒绝重复平台及错误产物扩展名。原更新公钥不变。

## 已取得的证据

Windows x64 本机已成功构建 release NSIS 安装程序。开发工具为 Bun 1.3.14、Node 22.22.0、Rust 1.100.1、Visual Studio 2022 C++ Build Tools 与 Windows SDK；工具链在项目外，没有修改全局 PATH。

- TypeScript 检查通过。
- Bun 全量 39 项测试通过，覆盖真实临时项目、文件与命令工具、取消、重启、Office、包内浏览器、网页协议、技能、图片与电脑控制协议。模型 HTTP 夹具明确标为夹具。Windows CI 的短路径断言修复后，相关 3 项技能测试再次通过（98 项断言）：使用 Node 发现的 canonical 路径，并验证它实际指向安装的技能文件，避免把 Bun 与 Node 不同的短路径解析当作产品失败。
- Rust 全量 29 项测试通过，覆盖 SQLite、提醒、凭据、权限、Worker 生命周期和 Windows Job Object。真实打包 Computer Use 服务测试在本机要求 `available=true`，已通过。
- 用户授权的 Newbee `gpt-6.1-sol` 实际读取并修复 `sum.mjs`，创建覆盖正数、负数和零的 Node 测试，运行 3 项测试通过，并收到完整 `run.completed`。项目位于仓库外隔离目录。
- Chat Completions 与 Responses 的真实短回复均 HTTP 200，分别收到 `[DONE]` 和 `response.completed`。此网关的该模型支持 `low/medium/high/xhigh/max`，不支持 `minimal`；本轮使用 `low`。一次未明确推理强度的长流遭遇 `UND_ERR_SOCKET`，按失败记录，没有自动重放副作用。
- 原生 WebView2 已实际打开、编辑模型设置，将授权 Key 保存到 Windows 系统凭据库并成功读取模型列表。Key 不写入源码、命令参数、浏览器存储或对话。
- 打包的 Windows Computer Use 侧车已连接官方服务，返回 `windows-sky`、工具目录及窗口列表。首次原生检测与对话失败的共同原因是上述路径前缀；修复后，使用相同扩展路径的 Rust 真实服务测试及原生界面“检测安装”均成功。
- 最终 NSIS 已安装到项目外的全新目录，未使用诊断替换版冒充安装验收。包内 Node、Runtime 与电脑控制脚本的 SHA256 与构建资源完全相同；宿主逐字节核对仅有 Tauri 官方的安装类型标记由 `UNK` 变为 `NSS`，与 NSIS 打包流程一致。
- 从全新安装目录启动后，原有隔离会话、模型及推理设置保留；通过系统凭据库读取授权 Key，真实模型回复“最终安装与会话恢复通过。”，任务回到“已就绪”。本轮 UI 自动化使用官方 Computer Use skill；安装与进程操作使用非 UI 的原生工具。
- 另将同一安装包安装到含中文和空格的 `DLOWAPI 中文 Path` 目录；宿主、Node 和两个执行脚本均与已验收版本 SHA256 相同。该目录下的原生应用成功恢复会话、读取系统凭据并完成真实模型对话，回到“已就绪”。

最终 Windows 安装程序为 `DLOWAPI_0.3.0_x64-setup.exe`，495,889,139 字节（472.92 MiB），SHA256：

```text
e5cb9d25cc86e6e3dbc29114ba6c1633df4bf13661f0c6482045f98a66f57a3e
```

本轮安装包的产品构建代码为 `4bdd0d4`；后续 `b0447c9` / `9ce7713` 仅修正测试及验收进程，不改变安装包内业务代码。本机验证使用项目外独立数据目录；测试凭据没有写入仓库或发行包。

macOS Apple Silicon 在 [首轮原生 CI](https://github.com/Dlow71/dlow-pet-agent/actions/runs/46436300905/job/141909084268) 上通过 TypeScript、39 项 Bun 测试、28 项 Rust 测试与 app / DMG 构建，源码为 `ce23536`。该基线 DMG 已下载并保留明确的提交来源；最新提交的重测与此结果分别记录。

[Windows 原生 CI](https://github.com/Dlow71/dlow-pet-agent/actions/runs/46448538594/job/141952399217) 已完整成功，包含 TypeScript、构建、全部 Bun / Rust 测试与 NSIS 安装包上传。Mac 首次排队未分配到 Runner，GitHub 的诊断为“Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times”；没有开始执行项目代码。单独重试后取得 Runner，38 项测试通过，完整工作台 UI 流程触发了原先 45 秒总超时。

这项 UI 流程此前在 Mac 正常耗时约 34 秒，在 Windows CI 约 26 秒。修复将总预算与既有 8 秒单步超时分开：子 Node 最多执行 80 秒，外层 90 秒；等待 `close` 收齐输出，并验证明确的验收完成标记。清理时等待 Runtime 真正关闭再删除临时目录。本机相关测试约 21 秒通过；此变更没有放宽单个 UI 操作的断言或跳过流程。

## 构建与发布

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun run test
cargo test --locked --release --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
bun run desktop:build --unsigned
```

`--unsigned` 仅用于本地预览，只关闭 updater 签名产物；默认正式构建仍要求既有更新私钥，不替换公钥或生成假的签名。

`verify-desktop.yml` 在 Windows x64 / Apple Silicon macOS 原生 Runner 上执行同一套检查、测试和预览安装包构建，无需发布密钥。`release.yml` 使用同样两平台矩阵，配置既有更新签名 Secret 后合并产物并创建草稿 Release，不覆盖已发布 Release，也不自动改变稳定 Latest。

本轮检查 GitHub 仓库时，只有 `updater-smoke-20261130` 的 Mac 预发布，Actions Secrets 列表为空。原签名私钥未在本机取得，不能宣称正式自动更新已完成。

## 验证边界

Windows ARM64、Intel Mac、无开发工具的独立机器、WebView2 未安装场景、首次系统权限、Windows 正式签名、卸载和跨版本自动更新仍需专门验收。Mac 历史实机证据继续有效于原记录范围，本次 Windows 验证不能替代 Mac GUI 实测。

Windows 电脑控制已验证真实服务、窗口列表及原生安装检测；完整“模型自主操作 GUI → 截图 → 完成任务”的原生授权流程尚未完成，用户已选择本轮先交付并保留此限制。官方运行时的首次启动可能请求交互授权；桥接未实现程序化 elicitation，保留真实失败并要求用户在官方应用完成设置，没有自动同意或绕过。

Computer Use 为可选实验能力，需要官方应用已安装并就绪；没有官方运行时仍可用对话、编码、Office、提醒和专用浏览器。其 JavaScript 拥有当前用户权限，任务授权不是系统沙箱，也不代替高影响操作的具体确认。
