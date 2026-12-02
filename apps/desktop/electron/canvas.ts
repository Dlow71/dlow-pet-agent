import { BrowserWindow, WebContentsView, session, type Session } from 'electron';
import { assert, hash } from './util';

type Bounds = { x: number; y: number; width: number; height: number };
type Connection = { origin: string; cookie: string; userId: number };
/** A dedicated trusted-site view, isolated from the desktop bridge and the general browser. */
export class CanvasWorkspace {
  private view?: WebContentsView;
  private partition?: Session;
  private origin = '';
  private userId?: number;
  private visible = false;
  private theme: 'light' | 'dark' = 'light';
  private bounds?: Bounds;
  constructor(private window: () => BrowserWindow | undefined) {}
  state() {
    const url = this.view?.webContents.getURL();
    return {
      connected: !!this.view,
      origin: this.origin || null,
      userId: this.userId ?? null,
      path: url ? new URL(url).pathname : '/image',
    };
  }
  async connect(connection: Connection, theme: 'light' | 'dark') {
    const url = new URL(connection.origin);
    assert(url.origin === connection.origin, 'Invalid Canvas origin');
    if (this.view && this.origin === connection.origin && this.userId === connection.userId) {
      const current = await this.tool('generation_get_status', { scope: 'all', limit: 100 }).catch(
        () => null,
      );
      assert(
        !(current?.tasks ?? []).some(
          (task: any) => task.status === 'queued' || task.status === 'running',
        ),
        'Wait for the active Canvas task before reconnecting',
      );
    }
    if (this.view && (this.origin !== connection.origin || this.userId !== connection.userId))
      await this.clear();
    if (!this.view) {
      this.partition = session.fromPartition(
        'persist:dlow-canvas-' + hash(connection.origin + '\n' + connection.userId).slice(0, 32),
      );
      this.partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      this.partition.setPermissionCheckHandler(() => false);
      this.view = new WebContentsView({
        webPreferences: {
          session: this.partition,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          navigateOnDragDrop: false,
        },
      });
      this.view.setVisible(false);
      this.origin = connection.origin;
      this.userId = connection.userId;
      const contents = this.view.webContents;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (event, target) => {
        if (new URL(target).origin !== this.origin) event.preventDefault();
      });
      contents.on('will-redirect', (event, target) => {
        if (new URL(target).origin !== this.origin) event.preventDefault();
      });
      contents.on('will-attach-webview', (event) => event.preventDefault());
      this.window()!.contentView.addChildView(this.view);
    }
    await this.partition!.cookies.set({
      url: connection.origin,
      name: 'ai_canvas_session',
      value: connection.cookie,
      path: '/',
      secure: url.protocol === 'https:',
      httpOnly: true,
      sameSite: 'lax',
    });
    this.theme = theme;
    await this.view.webContents.loadURL(connection.origin + '/image?embed=desktop&theme=' + theme);
    this.apply();
    return this.state();
  }
  layout(bounds: Bounds | undefined, visible: boolean) {
    if (bounds) {
      const win = this.window();
      assert(win, 'Open the workbench first');
      const area = win.getContentBounds();
      assert(
        Object.values(bounds).every(Number.isFinite) &&
          bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          bounds.x + bounds.width <= area.width + 2 &&
          bounds.y + bounds.height <= area.height + 2,
        'Invalid Canvas bounds',
      );
      this.bounds = {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      };
    }
    this.visible = visible;
    this.apply();
  }
  private apply() {
    if (!this.view) return;
    this.view.setVisible(this.visible && !!this.bounds);
    if (this.bounds) this.view.setBounds(this.bounds);
  }
  async navigate(path: string) {
    assert(
      ['/image', '/video', '/canvas', '/assets', '/prompts'].includes(path),
      'Unsupported creative workspace route',
    );
    const current = await this.tool('generation_get_status', { scope: 'all', limit: 100 });
    assert(
      !(current?.tasks ?? []).some(
        (task: any) => task.status === 'queued' || task.status === 'running',
      ),
      'Wait for the active Canvas task before switching pages',
    );
    await this.view!.webContents.executeJavaScript(
      `window.dlowCanvasNavigate(${JSON.stringify(path)})`,
    );
    return this.state();
  }
  async setTheme(theme: 'light' | 'dark') {
    if (this.theme === theme) return;
    this.theme = theme;
    if (this.view && new URL(this.view.webContents.getURL()).origin === this.origin)
      await this.view.webContents.executeJavaScript(
        `window.dispatchEvent(new CustomEvent('dlow-theme',{detail:${JSON.stringify(theme)}}))`,
      );
  }
  async tool(name: string, input: Record<string, unknown>) {
    assert(
      ['workbench_image_get_config', 'workbench_image_generate', 'generation_get_status'].includes(
        name,
      ),
      'Unsupported Canvas tool',
    );
    assert(
      this.view &&
        !this.view.webContents.isDestroyed() &&
        new URL(this.view.webContents.getURL()).origin === this.origin,
      'Connect Canvas from the creative workspace first',
    );
    const raw = JSON.stringify(input);
    assert(raw.length <= 16000, 'Canvas tool input too large');
    const result = await this.view.webContents.executeJavaScript(
      `(async()=>{const deadline=Date.now()+20000;while(typeof window.dlowCanvasTools!=='function'){if(Date.now()>deadline)throw Error('Canvas tools are not ready');await new Promise(resolve=>setTimeout(resolve,100));}return window.dlowCanvasTools(${JSON.stringify(name)},${raw})})()`,
    );
    assert(JSON.stringify(result).length <= 256 * 1024, 'Canvas tool result too large');
    return result;
  }
  async file(key: string) {
    assert(
      this.partition && this.origin && typeof key === 'string' && key.length <= 1000,
      'Invalid Canvas result',
    );
    const response = await this.partition.fetch(
      this.origin + '/api/files?key=' + encodeURIComponent(key),
      { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(30000) },
    );
    assert(response.ok, 'Cannot download Canvas result');
    const type = response.headers.get('content-type')?.split(';')[0];
    const extensions: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
    };
    assert(type && extensions[type] && response.body, 'Unsupported Canvas image result');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        assert(size <= 8 * 1024 * 1024, 'Canvas result exceeds 8 MB');
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const data = Buffer.concat(chunks);
    assert(data.length > 0, 'Canvas result is empty');
    const valid =
      type === 'image/png'
        ? data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : type === 'image/jpeg'
          ? data[0] === 255 && data[1] === 216
          : type === 'image/gif'
            ? /^GIF8[79]a$/.test(data.subarray(0, 6).toString('ascii'))
            : data.subarray(0, 4).toString('ascii') === 'RIFF' &&
              data.subarray(8, 12).toString('ascii') === 'WEBP';
    assert(valid, 'Canvas result does not match its image format');
    return { extension: extensions[type], dataBase64: data.toString('base64') };
  }
  async clear() {
    if (this.view) {
      this.window()?.contentView.removeChildView(this.view);
      this.view.webContents.close();
      this.view = undefined;
    }
    if (this.partition) await this.partition.clearStorageData();
    this.partition = undefined;
    this.origin = '';
    this.userId = undefined;
  }
}
