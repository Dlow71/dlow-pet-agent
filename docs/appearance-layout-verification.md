# 侧栏与图片附件外观调整

日期：2026-11-30（北京时间）。按用户要求只修改源码，不构建前端生产资源、Runtime 或原生安装包，不替换运行中的应用。

## 已实现

- 桌面侧栏改为 60px 图标栏与独立的项目/会话列表。主入口在上，工具与设置在下；悬停和键盘聚焦显示名称，当前页提供 `aria-current`。项目列表独立滚动，空项目默认收起，新增与计数在悬停/聚焦时显示，触屏保留操作入口。
- 会话列表移除重复的消息图标和树形竖线；AI 回复直接呈现正文，不显示品牌头像和名称。窄屏使用同样的双栏抽屉，支持 Escape、Tab 焦点循环及返回焦点；扩大窗口后退出抽屉状态。
- 图片附件放入输入框内，只显示缩略图与独立移除按钮，非图片保留紧凑文件名。移除只改变本次选择，不删除宿主文件；上传、会话绑定与发送协议继续使用原有实现。
- 图片使用独立灯箱：中性黑色遮罩、原图、下载与关闭图标，不使用文件卡片、彩色边框或信息面板。支持点击空白/Escape 关闭、键盘焦点恢复、真实加载失败及重试；文档预览沿用原有实现。

## 本机验证与边界

- `bun run --cwd apps/desktop typecheck` 通过。
- `bun test tests/sidebar-ui.test.ts` 通过：Vite 直接提供当前源码，内置 Chromium 检查导航、项目折叠、会话切换/新建/归档/恢复、列表滚动、明暗主题、中文与英文、900px/390px 宽度、420px 短窗口、抽屉焦点与尺寸切换。
- 同一回归实际派发浏览器 `ClipboardEvent/DataTransfer/File`，验证 FileReader 上传字节、输入框内缩略图、单个移除、原图解码、导出请求、空白/Escape 关闭、焦点恢复、损坏图片解码失败与重试，以及普通文档预览。
- 宿主数据和命令使用测试文件内明确标注的隔离夹具；导出只核对请求，未生成导出文件。未调用模型、读取真实凭据或修改用户数据。没有进行当前原生 WebKit、Windows 或 Intel Mac 的验收。
- 全仓类型检查期间发现并行开发的 `packages/agent-adapter/src/skills.ts` 缺少 `yauzl` 类型声明；本轮没有改动该模块，不据此宣称全仓检查通过。
- 日志：`/tmp/dlow-appearance-typecheck.log`、`/tmp/dlow-sidebar-test.log`。截图在忽略目录 `.local/screenshots/`：`sidebar-rail-{light,dark,zh,mobile}.png`、`appearance-combined-zh.png`、`composer-image-attachment.png`、`image-preview-{clean,mobile}.png`。
