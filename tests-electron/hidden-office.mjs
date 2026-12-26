// Development smoke entry only. Use real native dimensions without repeatedly
// activating test windows over the desktop. The packaged smoke runs unmodified.
import { app } from 'electron';
import { basename } from 'node:path';
if (
  app.isPackaged ||
  !basename(process.env.DLOW_PET_DATA_DIR ?? '').startsWith('waven-office-test-')
) {
  throw new Error('An isolated Office smoke profile is required');
}
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.on('browser-window-created', (_, win) => {
  win.show = win.showInactive = win.focus = () => {};
  win.webContents.setBackgroundThrottling(false);
});
await import('../apps/desktop/electron-dist/main.mjs');
