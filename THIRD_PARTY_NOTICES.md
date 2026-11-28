# Third-party components and artwork

This is a private development preview. No public distribution license has been selected for product code or the owner-supplied character artwork.

- **Pi Agent Core / Pi AI 1.6.1** — MIT, earendil-works/pi contributors. Agent execution, model transport and tool contracts. https://github.com/earendil-works/pi
- **Pi Web 0.19.0 client components** — MIT, original authors retained in `vendor/pi-web/LICENSE`. Source commit `7b77aa1a01a74597280dd5bbc9221195411bddf4`. The client subset is copied and adapted; the upstream Next.js backend, terminal and management endpoints are not distributed. See `vendor/pi-web/UPSTREAM.json`. https://github.com/agegr/pi-web
- **Playwright Core 1.65.1** — Apache-2.0. The complete driver package, notices and its pinned Chrome for Testing runtime are included. Browser runtime upstream licenses remain in the copied application directory. Browser redistribution terms and formal signing must be reviewed before a public release. https://github.com/microsoft/playwright
- **docx, ExcelJS, PptxGenJS, yauzl, fflate and xmldom** — upstream licenses apply. Used locally for real Office file processing, without requiring installed Office or Python.
- **Tauri and official plugins** — MIT / Apache-2.0. https://github.com/tauri-apps/tauri
- **React, Vite, Tailwind, Lucide, i18next, React Markdown, KaTeX, Mermaid and related packages** — upstream licenses apply; resolved versions are recorded in `bun.lock`. The runtime build generates a dependency license inventory under `resources/licenses/npm` (including build dependencies).
- **Node.js 22.22.0** — the official distribution's LICENSE and bundled third-party notices are copied into the application package.
- **Rust dependencies** — exact resolutions are in `apps/desktop/src-tauri/Cargo.lock`; upstream licenses apply. A complete publication-ready Rust attribution inventory remains a formal release requirement.
- **White bear atlas** — supplied by the project owner. See `assets/skins/white-bear/ATTRIBUTION.md`.
- **Application icon** — SVG drawn for this project, separate from the atlas.

New API remains a separate project by QuantumNous. This application connects through compatible network APIs and does not bundle its backend or dashboard.
