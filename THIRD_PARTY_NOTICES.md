# Third-party components and artwork

This is a private development preview. No public distribution license has been selected for product code or the owner-supplied character artwork.

- **Pi Agent Core / Pi AI 1.6.1** — MIT, earendil-works/pi contributors. Agent execution, model transport and tool contracts. https://github.com/earendil-works/pi
- **Pi Coding Agent 1.6.1** — MIT, earendil-works/pi contributors. The pinned upstream read/write/edit/list/search/shell tool factories and context summarization are reused inside the existing runtime; no separate CLI is installed. Search executable discovery is adapted to bundled app resources.
- **codex-computer-use-mcp 0.7.1** — MIT, Thomas Mustier and contributors. The pinned adapter's direct session/broker implementation is bundled on macOS; its LICENSE is included under `resources/licenses/Codex-Computer-Use-MCP-LICENSE.txt`. https://github.com/tmustier/codex-computer-use-mcp . This is a community adapter, not an official OpenAI integration. The official signed Codex/ChatGPT application and unified Computer Use components remain separate user-installed dependencies; their binaries are not redistributed here.
- **ripgrep 14.1.1 / fd 10.3.0** — MIT / Unlicense (ripgrep), MIT / Apache-2.0 (fd). Executables and their upstream licenses are copied into `resources/code-tools` at build time. No user-time download. https://github.com/BurntSushi/ripgrep and https://github.com/sharkdp/fd
- **Catppuccin file icons v1.26.0** — MIT. The selected light/dark SVG subset from the pinned Pi Web source is retained under `apps/desktop/public/icons/catppuccin`, with its license and upstream commit attribution.
- **Pi Web 0.19.0 client components** — MIT, original authors retained in `vendor/pi-web/LICENSE`. Source commit `7b77aa1a01a74597280dd5bbc9221195411bddf4`. The client subset is copied and adapted; the upstream Next.js backend, terminal and management endpoints are not distributed. See `vendor/pi-web/UPSTREAM.json`. https://github.com/agegr/pi-web
- **Playwright Core 1.65.1** — Apache-2.0. The complete driver package, notices and its pinned Chrome for Testing runtime are included. Browser runtime upstream licenses remain in the copied application directory. Browser redistribution terms and formal signing must be reviewed before a public release. https://github.com/microsoft/playwright
- **BetterOffice editors, engines, language resources and fonts** use Apache-2.0 and the applicable font licenses including OFL-1.1. The local distribution includes package notices and font licenses under `resources/runtime/licenses/npm`.
- **unpdf, PDF.js and image-size** provide local PDF text extraction and image metadata checks. Their upstream notices and bundled PDF.js license files are included in the same inventory.
- **docx, ExcelJS, PptxGenJS, yauzl, fflate and xmldom** — upstream licenses apply. Used locally for real Office file processing, without requiring installed Office or Python.
- **Electron 44.7.0** — MIT, Electron contributors. Desktop host, Chromium rendering and embedded browser views. Its official LICENSE and LICENSES.chromium.html accompany the application. https://github.com/electron/electron
- **electron-builder 26.17.0 / electron-updater 6.8.10** — MIT, electron-userland contributors. Native packaging and update integration (automatic updates are disabled in this preview). https://github.com/electron-userland/electron-builder
- **@napi-rs/keyring 2.1.2** — MIT, napi-rs contributors. Native system credential storage. https://github.com/Brooooooklyn/keyring-node
- **Koffi 2.15.2** — MIT, Niels Martignène and contributors. Windows Job Object ownership for private worker process cleanup. https://koffi.dev/
- **node-pty 1.1.0 / xterm.js** — MIT, respective contributors. Cross-platform PTY / ConPTY and terminal rendering. node-pty runs under the bundled standalone Node runtime. https://github.com/microsoft/node-pty and https://github.com/xtermjs/xterm.js
- **Historical Tauri / official plugins / portable-pty 0.9.0** — MIT / Apache-2.0 (Tauri), MIT (portable-pty). Retained migration reference source under `src-tauri`, excluded from the Electron production build. https://github.com/tauri-apps/tauri and https://github.com/wezterm/wezterm/tree/main/pty
- **React, Vite, Tailwind, Lucide, i18next, React Markdown, KaTeX, Mermaid and related packages** — upstream licenses apply; resolved versions are recorded in `bun.lock`. The runtime build generates a dependency license inventory under `resources/licenses/npm` (including build dependencies).
- **Node.js 22.22.0** — the official distribution's LICENSE and bundled third-party notices are copied into the application package.
- **Historical Rust dependencies** — resolutions are retained in `apps/desktop/src-tauri/Cargo.lock`; these are not built into the Electron preview.
- **White bear atlas** — supplied by the project owner. See `assets/skins/white-bear/ATTRIBUTION.md`.
- **Application icon** — SVG drawn for this project, separate from the atlas.

New API remains a separate project by QuantumNous. This application connects through compatible network APIs and does not bundle its backend or dashboard.
# ZCode

模型规则快照与受限 CEL 参数映射器来自 [zai-org/ZCode](https://github.com/zai-org/ZCode)，Apache-2.0。映射器提交为 `a4b4445141eb7d3b3e99eada9292775383bfc44e`，规则采用公开分发的 revision 50，来源和 SHA-256 见 `packages/contracts/data/model-rules.source.json`。许可证、上游 NOTICE 和修改记录位于 `vendor/zcode-model-option-map/`；许可证与 NOTICE 同时随桌面安装包分发。
