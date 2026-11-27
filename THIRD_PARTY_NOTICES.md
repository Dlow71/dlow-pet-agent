# Third-party components and artwork

This is a private development prototype. No public distribution license has been selected for product code or supplied character artwork.

- **Pi Agent Core / Pi AI 1.6.1** — MIT, earendil-works/pi contributors. Used for the agent loop, model transport, and tool contracts. https://github.com/earendil-works/pi
- **Tauri and official plugins** — MIT / Apache-2.0. https://github.com/tauri-apps/tauri
- **React, Vite, Lucide, i18next and react-i18next** — upstream licenses apply; exact dependency resolutions are preserved in `bun.lock`.
- **Node.js** — Node.js license and bundled dependency notices apply. The runtime build copies the installed official Node distribution's LICENSE when present.
- **Rust dependencies** — exact dependency resolutions are preserved in `apps/desktop/src-tauri/Cargo.lock`; their upstream licenses apply. A full distributable license inventory remains a release requirement.
- **White bear atlas** — supplied by the project owner for this prototype. See `assets/skins/white-bear/ATTRIBUTION.md`.
- **Application icon** — an SVG drawn for this project; independent of the supplied atlas.

The Pi Web source was inspected at a fixed commit for architecture research; it is not bundled, copied into the product source, or claimed as an implemented integration. Its upstream attribution is retained in the architecture decision record.

New API remains a separate project by QuantumNous. This application connects through a compatible network API and does not bundle its backend or dashboard.
