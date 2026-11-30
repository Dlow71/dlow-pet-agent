# 工作台增强与可选扩展评估

日期：2026-12-01。Windows / macOS 共用 Rust、React 和 Pi 代码。本轮只进行本机构建，不触发远程发行。

## 已实现

- 多供应商、独立凭据与模型列表；DLOWAPI 预填、自定义服务、Chat Completions / Responses / Anthropic Messages；兼容旧单配置和原系统凭据槽。保存时由 Rust 校验并白名单持久化元数据。
- 每个模型配置推理档位、输出 / 上下文、温度与图片能力。推理滑块按实际档位数呈现蓝紫渐变，加入少量星点和颜色过渡；下拉框、弹窗和新对话使用轻量动效。支持键盘、系统 / 应用减少动画和强制颜色。
- 新建、选择项目和添加附件先进入可复用草稿，首次发送通过宿主校验后才创建会话索引。草稿不进入侧栏对话列表。
- 删除对话需确认并清除应用私有的历史、任务记录和附件副本；保留项目与导出文件。删除失败时尝试恢复临时移动的文件，尚未实现进程崩溃跨重启恢复。移除工作空间只解除关联，保留源码和对话。
- 用户操作的真实终端，Windows 使用 ConPTY，macOS 使用 PTY，复用已有 xterm.js。终端绑定打开时的项目；切换聊天不会重定向运行中的命令，重新打开才切换目录。切换侧栏标签保留终端，关闭侧栏结束进程。
- 当前会话可移到侧栏，与项目文件并排；只渲染一个输入框，不建立额外会话，也不提供两轮父任务并发。
- 浏览器侧栏为现有受控 Chromium 的实时页面图像，复用同一进程和页面。没有页面时不启动浏览器 / Runtime；交互仍在现有浏览器窗口或模型工具内。没有内嵌可任意点击的新 WebView，也没有增加另一套浏览器内核。
- 参考 Pi 官方 subagent 示例，复用已安装 Agent Core 提供 `delegate_tasks`：每批 1–3 个独立分析助手，每用户请求最多 9 个；各自最多 10 轮 / 16 次只读工具 / 120 秒。只授予项目 read / ls / grep / find，没有命令、写入、电脑控制、浏览器、提醒和再委派工具。任务显式提供上下文，主代理核验结果；父任务取消向子代理传播。会产生额外模型用量，设置可关闭。

## Pi Web 与体积

完整旧入口保留在 `archive/pi-web-before-model-management-20261201`（起点 `9ce7713`）。移除独立 HTML、旧页面和运行时 HTTP / SSE 服务；测试 HTTP 服务放到 `tests/helpers`，不进入运行包。取消把整个前端重复复制到 `resources/web`，保留桌面实际依赖的 vendor ChatInput、MarkdownBody、主题与许可。

包体主要来自现有 Chromium、Node 与 WebView2 离线安装器。按用户要求保留这些完整功能依赖，不为了小幅体积收益继续裁剪。新增终端复用既有 JS 依赖，浏览器侧栏复用现有浏览器。

## 现成扩展的取舍

本产品使用 Pi Agent Core 与 Coding Agent 工具工厂，没有完整 CLI `ExtensionAPI` / TUI / sessionManager。npm 上存在扩展不等于能够直接安装进本产品；需要自研宿主适配的方向按用户要求跳过，没有增加占位模式或把提醒伪装成 AI 执行。

| 方向 | 检查的现成实现 | 判断 |
| --- | --- | --- |
| Git diff / review | 现有项目文件 Git 状态、暂存 / 未暂存 diff；内置 project-review 技能；[pi-simplify 0.2.3](https://github.com/MattDevy/pi-extensions) | 保留现有真实能力。插件通过 registerCommand / sendUserMessage / ctx.ui 工作，不能直接装入 Core 宿主，本轮不搬入 |
| 计划模式 | [Pi 官方 plan-mode 示例](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/plan-mode) | 依赖 CLI 命令、UI、活动工具切换和会话事件；需适配，跳过 |
| 目标模式 | [@schovest/pi-goal 0.2.1](https://github.com/schovest/pi-package-mono) | 依赖 ExtensionAPI、目标生命周期、会话与 TUI；需适配，跳过 |
| 完全授权 | 官方 permission-gate / confirm-destructive 示例；[@clawdbuilder/jig 0.5.11](https://github.com/ClawdBuilder/jig) | 前者是权限询问示例，后者另有插件管理和权限体系，都不是当前宿主的直接全授权开关；跳过，保留已有项目命令权限与任务授权 |
| 定时唤醒 AI | [@patimweb/pi-cron 2.2.1](https://github.com/patimweb-agents/pi-cron)、[pi-schedule-prompt 0.5.1](https://github.com/tintinweb/pi-schedule-prompt) | 依赖 CLI 子进程 / 完整会话 / UI 生命周期及独立任务存储。接入需另做宿主调度和凭据适配，跳过；Rust 本地到点提醒继续可用 |

仅查询 npm 元数据和只读检查包源码，没有安装上述扩展或执行其入口。

## 验证记录

当前通过 TypeScript 和前端 / Runtime 生产构建；真实 HTTP 协议夹具覆盖三种 API、并行代理隔离与取消；原生 ConPTY 测试实际向 Shell 输入变量表达式并核对计算后的输出。UI 测试覆盖供应商凭据元数据、推理键盘、草稿、删除取消 / 确认、移除项目、侧栏、深浅主题、对比度、窄窗口与减少动画。浏览器测试核对真实 JPEG、同一浏览器进程和预览不启动浏览器。

完整检查：TypeScript 通过；43 项 Bun 测试、433 项断言通过；34 项 Rust 测试通过。测试使用明确标注的协议 / 宿主夹具，不等于逐个供应商真实账户联调。前一阶段 Newbee 真实模型编码与安装验证见 [Windows 与 macOS 验证](windows-verification.md)。

最新 release 宿主另在隔离数据目录完成 WebView2 原生烟测：首次启动只有草稿；真实终端通过 Tauri Channel 输入变量表达式、取得计算结果并观察 Shell 正常退出事件；切换侧栏保持单一输入框；空浏览器预览保持 Runtime 停止；DLOWAPI 地址预填正确。烟测使用当前构建宿主的校验副本与同一构建资源，没有复用旧宿主冒充结果。开发调试端口仅用于此次测试，完成后关闭。

macOS 的本轮新增 UI / PTY 尚未实机复测，历史 Mac CI / 构建证据不能替代本轮验收。完整模型 Computer Use GUI 授权验收仍按用户选择保留限制，不再重复要求开启。

## 本地交付产物

`bun run desktop:build --unsigned` 已完成 Windows x64 release / NSIS 构建。安装包为 492,835,464 字节（470.00 MiB），保留现有 Node、Chromium 和 WebView2 离线安装依赖。本轮不继续进行微小体积裁剪。

交付副本：`F:/dlow-build-tools/releases/windows/DLOWAPI_0.3.0_x64-setup-20261201.exe`。SHA256：

```text
586ff584553f18c7183e326fb31afec32479b8f9884c66df23117ca6e0a000ea
```

交付副本与最终 NSIS 输出哈希一致。本轮完成最新宿主原生烟测，没有再次执行此新安装器的安装 / 升级 / 卸载流程；前一阶段安装器的中文空格路径和真实模型验证仍仅代表其记录范围。此包是未配置正式签名的本地预览，不是已发布稳定版；没有更换更新公钥、推送远程主分支或发布 Release。
