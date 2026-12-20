# Waven 日光海浪界面

合入 0.6.0 后，`ocean` 对应晴日海湾，`swell` 对应日光海浪与月光海浪，`ripples` 对应浅海晨光。旧版 `classic` 加载为 `ripples`。以下保留实验分支的原始记录。

本轮从 Electron 主线 `4cdd150` 开发。改动集中在桌面渲染层，沿用原有的权限确认、模型调用、提醒、会话和密钥管理。

## 外观和交互

- 「更多 → 外观 → 画布背景」提供日光海浪、浮光和蔚蓝浅滩。日光海浪在深色模式下自动换成月光海浪。原有背景在浅海晨光选项中，纯色和自定义图片仍可使用。
- 原设置中的 `ocean` 现在指向日光海浪，原图对应 `classic`。继续沿用之前的透明度和自定义图片。海浪位置会随新对话和正文状态变化，透明度由用户设置控制。系统或应用启用减少动态效果时，沿用现有的动效限制。
- 工作空间与权限位于输入框下方。工作空间菜单向上展开。选中工作空间、调用权限菜单和切换模型仍走原有宿主接口。欢迎页的快捷问题只填入草稿。
- 本次新增四个本地 WebP 文件。日光海浪来自一次 DLow 生成并经调色，月光海浪沿用同一水面。浮光来自光线折射计算，蔚蓝浅滩由仓库原水纹重新构图和调色得到。应用启动和切换背景无需生图服务。

## 验证范围

在 macOS Apple Silicon 上使用 Bun 1.3.13 和 Node 22.22.0。以下检查已通过。

- `bun run typecheck`
- `bun test tests/workbench-design-ui.test.ts tests/workspace-ui.test.ts tests/sidebar-ui.test.ts tests/theme-ui.test.ts tests/access-mode-ui.test.ts tests/controls-ui.test.ts` 的 8 项渲染和交互测试。使用隔离数据，覆盖背景资源解码、重新载入、透明度、深浅主题、权限菜单、草稿、中英文和窄窗口布局。
- `bun run test:electron` 的 26 项宿主测试。
- 本地 Electron 加载编译后的页面，独立用户目录下的新窗口已打开。对比页使用示例会话截图，未向对话模型提交请求。

外置盘上的 Waven Preview.app 已生成并通过构建脚本的本地签名校验。直接从该盘运行打包版时，自动启动检查等待 25 秒和延长至 180 秒均超时。当前验证不覆盖该盘直接运行、Developer ID 签名、公证、正式更新、真实付费对话、Windows、Linux 或 Intel Mac。

本机已执行 `bun run desktop:preview --dir` 和 `bun run desktop:release:unsigned`，产物目录通过 `--output-dir` 指向外置盘。两次构建与应用包签名校验均通过。DMG 和 ZIP 仅供本地验证，未发布。
