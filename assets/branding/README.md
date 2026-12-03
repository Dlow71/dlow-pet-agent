# DLOWAPI desktop icons

These exports use the current blue/teal DLOWAPI trademark in `apps/desktop/src/assets/brand.png`, on a white rounded square with transparent outer corners. The trademark is preserved without redrawing or stretching.

- `app-icon.png`: 1024×1024 macOS Dock image; the artwork is centered at 896×896 inside the canvas. The opaque white square spans 864 pixels (84.4% of the canvas, measured at alpha > 0.5), matching neighboring Dock icons more closely.
- `window-icon.png`: 256×256 window/tray image.
- `app-icon.icns`: macOS application bundle icon.
- `app-icon.ico`: Windows application/installer icon.

The macOS PNG and ICNS were reduced on 2026-12-03 after Dock comparison showed the previous 97.85% white square was oversized. Windows ICO and window/tray assets keep their existing sizing. Electron builds consume this directory directly; historical `src-tauri/icons` files are not the Electron icon source. macOS also explicitly sets the running Dock icon, including development launches where the executable belongs to Electron.
