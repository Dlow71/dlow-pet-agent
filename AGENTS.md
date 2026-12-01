# Dlow Pet Agent

- This is an independent desktop product. New API is an optional model gateway, accessed only through network APIs.
- Use Bun for TypeScript dependencies and scripts, Electron/TypeScript for the desktop host, and a separate Node process for the on-demand Pi Agent runtime. The pre-migration Tauri implementation is preserved on codex/tauri-preserved-20261201.
- Do not use skills unless explicitly requested. Keep progress messages brief and factual.
- Preserve real execution: never replace model calls, saved reminders, or generated artifacts with fake successes.
- The host owns SQLite, permissions, reminders, and credentials. The runtime owns conversation execution and transcripts. UI code owns neither.
- Keep secrets out of browser storage, logs, repository files, command arguments, and model context.
- Skin assets contain data only. Keep character appearance independent from sessions, tools, and reminders.
- Maintain English and Chinese UI translations. Native development is preferred; do not introduce Docker.
- Record the difference between implemented, locally verified, and unverified platform support.
- Before delivery, run TypeScript checks, meaningful behavioral tests, and a native release build when the toolchain is available.
