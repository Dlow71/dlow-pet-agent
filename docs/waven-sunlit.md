# Waven 桌面端界面和交互验证

## 界面

- 工作台默认使用「晴日海湾」。海湾插画由生图模型生成，压缩为约 62 KiB 的本地 WebP，正文与背景之间有一层随主题变化的遮罩。外观页保留「浅海晨光」水纹、纯色、自定义图片和透明度选项。原有的 `ocean` 设置会显示新图，选 `ripples` 可恢复旧图。
- 紧凑项、控件、浮层和大面板的圆角分别为 6、8、12、16 像素。完全访问入口使用警示图标和文字，选中项有勾选和浅琥珀底，风险说明使用正文颜色。权限仍由 Electron 宿主处理。
- 设置按功能分组。窄窗口退出分类菜单会把焦点还给按钮，设置打开时不会触发工作台的搜索和新建会话快捷键。MCP 配置保存或导入失败时保留输入。
- 滚动到历史记录后，后续流式文本保留阅读位置。点击回到最新消息按钮可重新跟随回复。

## 点击响应

在同一台 Apple Silicon Mac 上，用相同的 Chromium、1180 × 800 窗口和生产构建比较。测试会话有 120 条消息，其中 60 条包含 Markdown。每项预热两次，然后测量十次。下表为中位数，单位为毫秒。

| 操作 | main · 4cdd150 | 改版后 |
| --- | ---: | ---: |
| 收起会话侧栏 | 22.25 | 1.70 |
| 打开常规设置 | 24.60 | 5.00 |
| 打开权限菜单 | 1.35 | 1.50 |

脚本关闭动效，从触发点击计时，到观察到目标节点可见且完成布局为止。它不测量屏幕绘制、网络等待或模型响应。权限菜单主要改进辨识度和键盘操作。收起侧栏和切换设置时，未变化的聊天记录可复用已有渲染结果，模型表单推迟到首次打开时挂载。

复测时先在基线工作树构建并保留独立的 `dist` 副本。在当前版本执行 `bun run build` 后，使用同一份脚本分别指定旧版和当前产物。

```sh
apps/desktop/resources/node --experimental-transform-types tests/workbench-interactions.ts /path/to/baseline/dist
apps/desktop/resources/node --experimental-transform-types tests/workbench-interactions.ts
```

耗时仅作本机参考。`bun test tests/workbench-design-ui.test.ts` 单独验证交互，不使用固定的速度阈值。

## 核验范围

本机为 macOS 26.5.1 arm64，使用 Node 22.22.0、Bun 1.3.13 和 Electron 44.7.0。

| 检查 | 本机结果 |
| --- | --- |
| `bun run typecheck` | 通过 |
| `bun run test` | 120 项通过 |
| `bun run test:electron` | 26 项通过 |
| `bun run desktop:release:unsigned` | 生成 Apple Silicon 版应用、DMG 和 ZIP，使用本地临时签名 |
| `bun run test:electron:smoke --packaged apps/desktop/release/mac-arm64/Waven.app/Contents/MacOS/Waven` | 将应用复制到仓库外，26 项检查通过 |

已通过应用临时签名检查、DMG 校验和 ZIP 完整性测试。

在隔离资料目录中检查了浅色和深色外观、权限切换与恢复、会话分支、流式取消、MCP 进程、浏览器审批、终端、Office 文件生成与预览，以及重启后保存的会话和提醒。冒烟测试使用本地模型协议测试服务，实际执行 Electron、Pi 和工具链。

本次未验证 Windows、Linux 或 Intel Mac，未使用真实云端账号和付费模型，也未测试线上更新投递。安装包未使用 Apple Developer ID 签名或公证，未发布。
