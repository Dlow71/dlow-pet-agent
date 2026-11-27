# Dlow Pet Agent

一个本地优先的桌面 AI 伙伴。桌宠、气泡聊天和工作台共用会话；提醒由 Rust 宿主独立保存和调度，AI 引擎按需运行。

本仓库独立于 New API。DlowAPI / New API 作为可选的 OpenAI 兼容模型服务，通过 API 接入。

## 当前交付

这是 **M0 技术原型**，不是完整发行版。

- Tauri 2 + Rust 桌面宿主，透明置顶白熊、四帧眨眼、拖动、托盘、隐藏、整窗穿透与恢复。
- React 工作台与小聊天窗口，使用同一个会话和执行入口。
- SQLite 单次提醒，手动创建、模型工具创建、完成、延后十分钟、取消与重启后的到期补偿。
- Pi Agent Core 受控运行时：流式对话、停止、单任务互斥、请求去重、本地会话保存、工具与时间预算。
- 只有 `create_reminder` 和 `list_reminders` 两个工具。没有 Shell、插件自动加载、任意文件或 MCP 入口。
- 密钥存储在系统凭据库中。前端不保存密钥，Node 通过私有标准输入管道按需获取密钥。
- 运行包内包含 Node 和 Pi 适配层，应用不要求使用者安装 Node。
- 中文、英文界面，减少动态效果与角色大小设置。

皮肤导入、文件工具、周期提醒、全局快捷键、外部浏览器工作台、自动更新、正式签名和 Windows 实机验证仍待完成。

## 开发

需要 Bun、Rust stable 和对应平台的 Tauri 原生构建工具。macOS 使用 Xcode Command Line Tools。

```sh
bun install --frozen-lockfile
bun run dev             # 浏览器中的离线 UI 预览，不提供 AI 或原生桌面功能
bun run desktop         # 原生桌宠，自动准备运行包
```

首启只显示桌宠。点击白熊打开随手聊；下方展开图标打开工作台；托盘可以显示、恢复点击或退出。

也可以给应用二进制传入 `--workbench`，直接打开工作台。

在设置中填写 Base URL、模型名与自己的 API Key。默认地址为 `https://www.dlowapi.me/v1`，可修改为其他兼容接口。测试连接只查询模型列表；发送消息会产生相应模型服务费用。

```sh
bun run typecheck
bun run build
bun run test
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
bun run desktop:build
```

macOS 应用输出到 `apps/desktop/src-tauri/target/release/bundle/macos/Dlow Pet.app`。开发脚本会在子进程 PATH 中查找 `~/.cargo/bin`，不会修改 shell 配置。

浏览器预览中的提醒保存在该浏览器的本地存储中，只有页面打开时才调度，且不与原生应用数据混用。正式提醒验收必须在原生应用中完成。

## 本地数据与执行边界

- Rust：应用数据目录中的 `companion.sqlite`，保存提醒、设置、任务和会话索引。
- Node：同目录 `sessions/*.json`，原子写入对话与工具记录。Rust 只读取其 UI 投影。
- 系统凭据库：服务 `com.dlow.pet-agent`、账户 `model-provider`，不随项目或应用包分发。
- Node 随任务按需启动，无任务五分钟后关闭；关闭 AI 引擎不影响已经保存的提醒。
- 只管理本应用创建的 Node 进程。Runtime 没有公开 HTTP 监听端口，前端不能获得通用进程或文件执行入口。
- 应用完全退出或机器休眠期间不保证准点提醒，恢复后显示错过的提醒。数据库去重不等同于操作系统通知严格只投递一次。
- 原型会保留中断任务并拒绝自动重跑，需要新建会话继续，避免未知结果的工具被重复执行。

联调时可以通过 `DLOW_PET_DATA_DIR` 指定独立测试目录；不要把真实密钥放进该目录或仓库。

## 设计与下一步

- [原始产品规划](docs/product-plan.md)
- [运行时路线决策](docs/adr-0001-controlled-runtime.md)
- [阶段验收记录](docs/m0-verification.md)
- [皮肤素材来源](assets/skins/white-bear/ATTRIBUTION.md)
- [第三方说明](THIRD_PARTY_NOTICES.md)

下一阶段依次补齐：更完整的提醒恢复策略与周期规则 → 授权文本文件工具与真实产物 → 皮肤包导入协议 → Windows 验证与发行准备。
