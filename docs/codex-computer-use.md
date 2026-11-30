# Codex 电脑控制接入与验证

日期：2026-11-30（北京时间）。状态：实验性 Windows / macOS 接入，默认关闭。Windows 最新结果见 [Windows 验证记录](windows-verification.md)；下文 Mac 实机证据为此前轮次。

## 使用方法

1. 安装官方 Codex 或 ChatGPT 桌面应用，在官方应用中完成统一版 Computer Use 组件的设置。仅安装 Codex CLI 不够；旧版十工具运行时不在本次支持范围。
2. DLOWAPI → 设置 → 内置工具 →「检测安装」。macOS 检查适配器与官方组件签名；Windows 实际连接官方本机服务并请求窗口列表，不只检查文件存在。检测成功不代表所有系统权限或目标应用均已可用。
3. 开启「Codex 电脑控制」并保存；选择支持图片输入的模型，在模型设置中开启图片支持。
4. 在对话中明确说明操作目标，例如「用计算器计算 123 × 456，并读取结果」。Pi 按需加载 `computer`，第一次实际调用前由宿主请求本次任务授权。
5. 按官方组件提示授予屏幕录制和辅助功能权限。登录、任意授权表单由用户在官方应用完成；当前桥接会拒绝其程序化 elicitation 请求。
6. 停止任务会撤销本次电脑控制权限并关闭私有执行会话。下一任务重新加载和授权，不能继续使用上次的 REPL 变量。

截图会发给用户配置的模型服务，并保存在本地对话记录中。授权覆盖当前系统用户可访问的应用、浏览器、文件和网络；这是任意 JavaScript 执行环境，不提供按应用、工作空间或站点隔离的系统沙箱。任务授权不能视为具体提交、删除、付款等操作的确认；模型收到官方操作策略，高影响操作仍需按场景与用户确认。当前没有把原始 JavaScript 改造成逐项动作的强制拦截器。

## 接入选择

macOS 使用社区项目 [codex-computer-use-mcp](https://github.com/tmustier/codex-computer-use-mcp)，固定 **0.7.1**，MIT。Windows 使用 MCP SDK **1.32.1**，连接已安装官方 `cua-repl` / `node_repl` 与 `@oai/sky`，不自行实现原生 helper 协议。桥接依赖官方应用的内部布局，官方升级后可能需要同步适配；不代表官方对本产品接入提供稳定性承诺。

官方应用和组件由用户自行安装；Windows 当前适配 Codex 安装的 `AppData/Local/OpenAI/Codex/runtimes/cua_node` 及插件配置，其他安装布局尚未验证。产品只打包桥接代码和开源依赖，不分发官方二进制；Windows 不导入 Mac 社区适配器。独立 Office 和专用浏览器能力可单独使用。

Pi 仍是唯一对话执行引擎，继续使用原有模型网关；未启动第二个 Codex 模型会话，也不把模型 API Key 传给电脑控制侧车。没有接入通用 MCP/社区插件管理器。

## 代码边界

```text
Pi Agent → load_capability("computer") → cua_repl / cua_repl_reset
    → 私有 host bridge → Rust 检查当前任务、开关、视觉能力、任务授权
    → Rust 管理的 Node 侧车 → 固定社区适配器
    → 已安装且签名通过的官方 app-server / unified cua_repl
    → 原生应用 / 浏览器；文字和截图返回同一 Pi 对话
```

- `packages/capabilities/src/computer.ts`：动态读取官方工具描述与 schema；串行执行、不自动重放；图像保留为图片块。限制代码、超时、返回文字和图像大小。
- `packages/capabilities/src/codex-service.ts`：私有 JSON-lines 协议；接入官方统一运行时，真实错误原样作为失败，外部授权表单被拒绝；不接受用户指定程序或模型凭据。
- `apps/desktop/src-tauri/src/computer.rs`：宿主拥有侧车、会话和当前任务身份；独立于模型进程管理。清空继承环境，仅保留 HOME/用户/临时目录/语言及固定 PATH；状态目录 Unix 0700。
- 宿主验证 `runId/sessionId`、设置、视觉能力和参数；实际执行前按任务授权，授权后重验任务。取消先撤销，随后停止侧车；旧任务的排队/延迟请求不能获得新任务权限。
- 正常完成、失败、取消、模型运行时异常和应用退出均关闭自有会话。仅记录本次启动的私有 broker 进程组，按进程启动身份核对后清理；不会终止用户官方应用的共享 Computer Use 服务。强杀/进程崩溃时的极端后代进程清理不宣称绝对保证。
- 设置安装检测是固定只读命令；UI 无 `computer_execute` 或 `computer_describe` 通用调用权限。网页兼容入口也保留固定命令白名单。
- `scripts/build-runtime.ts`：macOS 打包侧车、适配器许可和版本清单。官方组件不存在或不兼容时返回真实错误。

## 本地验证

当前机器：Apple Silicon / macOS，Node **22.22.0**、Bun **1.3.13**、Pi **1.6.1**。

真实安装检测识别为 `cua_repl`，签名校验通过；broker `codex-cli 0.171.0-alpha.13`，官方客户端 build `1001980`。本机通过已安装的 **ChatGPT.app** 提供官方组件，未依赖 `/Applications/Codex.app` 必须存在。

真实 GUI smoke 使用**打包后的侧车**创建官方执行会话，获取计算器的最新辅助功能界面，输入 `123 × 456`，再次观察到结果 **56,088**；同时返回 `image/jpeg` 截图块，`isError=false`，最后正常关闭会话。这是实际应用操作；不是预设回复或模型协议夹具。

`bun run typecheck` 已通过；`bun run test` **34 项通过、0 失败**；`cargo test --release --lib` **23 项通过、0 失败**。

`bun run desktop:build` 已成功生成原生 release 应用：`apps/desktop/src-tauri/target/release/bundle/macos/DLOWAPI.app`（约 781 MiB）。包内 Runtime、电脑控制侧车、版本清单和适配器许可证与已测试资源的 SHA-256 一致；以包内 Node、清空继承环境执行安装检测，得到 `available=true`。记录为 `.local/package-computer-use.json`。

自动验证包含：

- 编译 Runtime + HTTP 模型协议夹具：按需加载、图片输入限制、Chat Completions / Responses 的截图图片块、跨任务重新加载、对话落盘无模型密钥。模型端是明确的协议夹具，不能据此宣称真实模型自主完成了 GUI 任务。
- Rust + 真实 Node 协议侧车夹具：撤销后拒绝旧任务、受限环境、关闭后新进程、取消执行、仅回收登记的私有 broker 组；参数边界和未知字段拒绝。
- 真实生产 UI + 专用 Chromium + 宿主 fixture：英文/中文开关与保存、安装未就绪/就绪展示、截图去向说明。原生安装检测与 GUI smoke 单独执行，不把 UI fixture 当作系统权限验收。

测试、类型检查和构建结果见本轮 `.local/typecheck-computer-use.log`、`tests-computer-use.log`、`rust-computer-use.log`、`build-computer-use.log`。中文设置截图为 `.local/screenshots/codex-computer-use-zh.png`。这些文件被 Git 忽略，不含用户模型密钥。

## 支持与待验收

| 范围 | 状态 |
| --- | --- |
| macOS Apple Silicon，已有统一版官方组件与系统权限 | 真实适配器操作与截图已在本机验证 |
| Host 权限、停止与跨任务隔离 | 已实现；协议/进程行为测试覆盖，完整原生授权弹窗仍待人工验收 |
| 真实模型自主 GUI 任务 | 本轮未调用用户真实网关或读取用户凭据；模型链路使用协议夹具 |
| 全新机器、首次权限引导、多个官方应用版本 | 未完整验收 |
| Intel Mac、多屏、缩放、浏览器扩展与各网站登录流程 | 未验收 |
| Windows x64 电脑控制 | 已增加官方 Windows 运行时桥接，最新范围见 Windows 验证记录 |
| Linux 电脑控制 | 当前不支持，宿主明确拒绝 |
| 正式签名、公证、发行更新兼容 | 未验收 |
| 用户主动整屏/区域截图快捷入口、截图翻译 | 本次未提供；电脑控制截图通过模型工具调用取得 |

## 测试运行说明

使用 `bun run test`（`bun test ./packages ./tests`）。本机 Bun 1.3.13 下，不带 `./` 的路径筛选曾稳定出现子 Node 提前正常退出、无输出；相同文件以显式相对路径运行通过，独立 Node/Python 启动也正常。测试脚本改为显式相对路径，未以跳过断言或假响应掩盖失败。原生 debug 测试编译曾因磁盘空间不足中止，使用 `cargo clean --profile dev` 仅清理本项目生成的 debug 缓存，随后以 release 测试与构建验证。
