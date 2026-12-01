import updaterPackage from 'electron-updater';
const { autoUpdater } = updaterPackage;
import { assert } from './util';
export class Updates {
  status: any;
  constructor(
    readonly version: string,
    readonly enabled: boolean,
    readonly changed: (status: any) => void,
    readonly beforeInstall: () => void,
  ) {
    this.status = {
      phase: 'idle',
      currentVersion: version,
      downloaded: 0,
      total: null,
      error: null,
    };
    if (enabled) {
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      autoUpdater.channel = 'electron';
      autoUpdater.allowDowngrade = false;
      autoUpdater.on('checking-for-update', () => this.set({ phase: 'checking', error: null }));
      autoUpdater.on('update-available', (v) =>
        this.set({
          phase: 'available',
          version: v.version,
          notes: typeof v.releaseNotes === 'string' ? v.releaseNotes : null,
        }),
      );
      autoUpdater.on('update-not-available', () => this.set({ phase: 'current' }));
      autoUpdater.on('download-progress', (p) =>
        this.set({ phase: 'downloading', downloaded: p.transferred, total: p.total }),
      );
      autoUpdater.on('update-downloaded', () => this.set({ phase: 'ready' }));
      autoUpdater.on('error', () =>
        this.set({
          phase: 'error',
          error: 'Cannot verify or download this update. Try again later.',
        }),
      );
    }
  }
  private set(value: any) {
    Object.assign(this.status, value);
    this.changed({ ...this.status });
  }
  async action(name: string) {
    if (name === 'get_update_status') return { ...this.status };
    if (!this.enabled) {
      this.set({
        phase: 'error',
        error:
          '此 Electron 预览版请通过新安装包手动升级。/ Install a newer Electron preview manually.',
      });
      return { ...this.status };
    }
    if (name === 'check_update') {
      assert(
        !['checking', 'downloading', 'installing'].includes(this.status.phase),
        'An update operation is running',
      );
      await autoUpdater.checkForUpdates();
    } else if (name === 'download_update') {
      assert(this.status.phase === 'available', 'No update is available');
      this.set({ phase: 'downloading' });
      await autoUpdater.downloadUpdate();
    } else if (name === 'install_update') {
      assert(this.status.phase === 'ready', 'Download an update first');
      this.beforeInstall();
      this.set({ phase: 'installing' });
      autoUpdater.quitAndInstall(false, true);
    } else throw new Error('Unknown update action');
    return { ...this.status };
  }
}
