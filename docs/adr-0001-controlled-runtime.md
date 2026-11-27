# ADR 0001：首轮原型使用受控 Pi Runtime

日期：2026-11-27。状态：用于 M0 原型；Pi Web 产品分支复用尚未实施。

## 源码核查

核查上游 `agegr/pi-web` commit `7b77aa1a01a74597280dd5bbc9221195411bddf4`，package 0.19.0，锁定的 Pi 包版本为 1.6.1。

- `lib/rpc-manager.ts` 的标准会话工厂注册 codemode/MCP、项目命令 Bash/PowerShell 和子任务扩展，并保留已安装扩展工具。
- `app/api/tools/settings/route.ts` 可以修改默认工具与 codemode 设置。
- `app/api/skills/install/route.ts` 调用 npx 安装资源。
- `docs/integrations.md` 的公开集成点主要是浏览器会话菜单和扩展存活租约，尚不能直接表达宿主管理的工具策略、凭据代理与私有通信。

以上是源码证据，**不是已经运行并证明 Pi Web 无法安全裁剪**。可靠复用需要改造会话工厂并逐一审查管理入口；隐藏界面或选择空工具集不足以完成本产品的边界。

证据永久链接：

- https://github.com/agegr/pi-web/blob/7b77aa1a01a74597280dd5bbc9221195411bddf4/lib/rpc-manager.ts
- https://github.com/agegr/pi-web/blob/7b77aa1a01a74597280dd5bbc9221195411bddf4/docs/integrations.md
- https://github.com/agegr/pi-web/blob/7b77aa1a01a74597280dd5bbc9221195411bddf4/app/api/tools/settings/route.ts

## 决策

首轮选择原规划中的备用方向：直接复用 `@earendil-works/pi-agent-core@1.6.1` 和 `pi-ai@1.6.1`，由自有适配层负责产品工具、事件、预算和会话持久化。没有重写 Agent 执行循环。

Host 与 Runtime 使用继承的私有 stdin/stdout 通道，而非公开本机 HTTP 端口；这避免在只需要原生窗口的原型中增加第二套网络鉴权。所有业务写入工具通过 Host 执行。

工作台目前是与小聊天窗口共享 React 组件及宿主状态的原生窗口，**不是 Pi Web，也不是外部浏览器工作台**。原规划中的网页工作台能力没有被标记为完成。

## 后果

宿主、提醒与运行时边界可以先形成可验收闭环，代价是聊天 UI、会话保存与后续产物展示需要自行维护。后续可以继续评估 Pi Web 视图复用，但不同时启动第二个 Agent 后台。

若引入外部浏览器工作台，必须先增加实例鉴权、单次 bootstrap、同源会话和事件恢复协议；不能直接把当前 Tauri IPC 暴露给网页。
