import { BrowserWindow, WebContentsView, session, shell, type Session } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isAbsolute, join, extname } from 'node:path';
import { existsSync, lstatSync } from 'node:fs';
import { assert, inside, uuid } from './util';
type Tab = {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  root: string;
  view?: WebContentsView;
};
export function browserAllowed(value: string, root: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (['http:', 'https:'].includes(url.protocol))
      return ![
        'dlow.local',
        'app.dlow',
        'tauri.localhost',
        'ipc.localhost',
        'asset.localhost',
      ].includes(url.hostname.replace(/\.$/, ''));
    if (url.protocol === 'file:') {
      inside(root, fileURLToPath(url));
      return true;
    }
  } catch {}
  return false;
}
export function resolveLink(root: string, href: string): URL {
  assert(
    typeof href === 'string' &&
      href.trim().length > 0 &&
      href.length <= 8192 &&
      !/[\x00-\x1f]/.test(href),
    'Enter a website address or local document path',
  );
  href = href.trim();
  assert(
    !href.startsWith('//') && !href.startsWith('\\\\'),
    'Network file paths are not supported',
  );
  if (
    !href.includes('://') &&
    !href.includes('\\') &&
    !existsSync(join(root, href)) &&
    !/\.(html?|pdf|md|txt|json|svg|png|jpe?g|csv|docx|xlsx|pptx|exe|dll|bat|cmd|ps1|sh)(?:$|\/)/i.test(
      href,
    )
  ) {
    const authority = href.split(/[/?#]/)[0],
      local = /^(localhost|127\.|192\.168\.|10\.|\[)/i.test(authority),
      port = /:\d+$/.test(authority);
    if (!authority.includes(' ') && (local || port || authority.includes('.')))
      href = `${local || port ? 'http' : 'https'}://${href}`;
  }
  let url: URL;
  if (/^[a-z]:[\\/]/i.test(href) || isAbsolute(href)) url = pathToFileURL(href);
  else if (/^https?:/i.test(href) || href.startsWith('file:')) url = new URL(href);
  else {
    assert(!href.split('/')[0].includes(':'), 'Only websites and local documents can be opened');
    url = new URL(href, pathToFileURL(join(root, '/')));
  }
  assert(
    browserAllowed(url.href, root),
    'Only websites and documents within the conversation folder can be opened',
  );
  if (url.protocol === 'file:') {
    const path = fileURLToPath(url);
    assert(
      lstatSync(path).isFile() &&
        [
          '.html',
          '.htm',
          '.pdf',
          '.txt',
          '.md',
          '.csv',
          '.json',
          '.png',
          '.jpg',
          '.jpeg',
          '.gif',
          '.webp',
          '.svg',
          '.docx',
          '.xlsx',
          '.pptx',
        ].includes(extname(path).toLowerCase()),
      'This file type cannot be opened from a conversation',
    );
  }
  return url;
}
export class EmbeddedBrowser {
  private tabs: Tab[] = [];
  private active?: string;
  private visible = false;
  private bounds?: { x: number; y: number; width: number; height: number };
  private session?: Session;
  constructor(
    readonly window: () => BrowserWindow | undefined,
    readonly changed: () => void,
    readonly agent?: import('./agent-browser').AgentBrowser,
  ) {}
  state() {
    return { shared: this.agent?.shared ?? null, tabs: this.tabs.map(({ view: _, root: __, ...t }) => t), active: this.active ?? null };
  }
  private getSession() {
    if (!this.session) {
      const s = session.fromPartition(`dlow-browser-${uuid()}`, { cache: false });
      s.setPermissionRequestHandler((_c, _p, done) => done(false));
      s.setPermissionCheckHandler(() => false);
      s.on('will-download', (e, item, wc) => this.agent ? this.agent.onDownload(e, item, wc) : e.preventDefault());
      s.webRequest.onBeforeRequest((details, callback) => {
        const tab = this.tabs.find((t) => t.view?.webContents.id === details.webContentsId);
        callback({ cancel: !tab || !browserAllowed(details.url, tab.root) });
      });
      this.session = s;
    }
    return this.session;
  }
  private ensure(tab: Tab) {
    if (tab.view || !tab.url) return;
    const win = this.window();
    assert(win, 'Open the workbench to browse pages');
    const view = new WebContentsView({
      webPreferences: {
        session: this.getSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        navigateOnDragDrop: false,
      },
    });
    tab.view = view;
    const wc = view.webContents;
    wc.on('did-start-navigation', ({ url, isMainFrame }) => {
      if (isMainFrame) this.agent?.navigated(wc, url);
    });
    wc.on('destroyed', () => this.agent?.navigated(wc, ''));
    wc.setWindowOpenHandler(({ url }) => {
      if (browserAllowed(url, tab.root)) void wc.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => {
      if (!browserAllowed(url, tab.root)) e.preventDefault();
    });
    wc.on('will-redirect', (e, url) => {
      if (!browserAllowed(url, tab.root)) e.preventDefault();
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.on('page-title-updated', (_e, title) => {
      tab.title = title.slice(0, 160);
      this.changed();
    });
    const update = () => {
      if (wc.isDestroyed()) return;
      tab.url = wc.getURL() || tab.url;
      tab.loading = wc.isLoading();
      this.changed();
    };
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', update);
    wc.on('did-navigate', update);
    wc.on('did-navigate-in-page', update);
    win.contentView.addChildView(view);
    void wc.loadURL(tab.url).catch(() => {
      tab.loading = false;
      this.changed();
    });
    this.apply();
  }
  private apply() {
    const win = this.window();
    if (!win) return;
    for (const t of this.tabs)
      if (t.view) {
        const show = this.visible && t.id === this.active && !!this.bounds;
        t.view.setVisible(show);
        if (show) t.view.setBounds(this.bounds!);
      }
  }
  layout(bounds: any, visible: boolean) {
    assert(typeof visible === 'boolean', 'Invalid browser visibility');
    if (bounds) {
      assert(
        ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(bounds[k])) &&
          bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.width >= 1 &&
          bounds.height >= 1,
        'Invalid browser bounds',
      );
      const size = this.window()?.getContentSize();
      assert(
        size && bounds.x + bounds.width <= size[0] + 2 && bounds.y + bounds.height <= size[1] + 2,
        'Browser bounds exceed the workbench',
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
  async open(url: URL, root: string, replace: boolean) {
    this.agent?.revoke();
    let tab = this.tabs.find((t) => t.id === this.active && (replace || !t.url));
    if (!tab) {
      assert(this.tabs.length < 8, 'Close a browser tab before opening another');
      tab = { id: `browser-${uuid()}`, url: '', title: '', loading: false, root };
      this.tabs.push(tab);
    }
    if (tab.view && tab.root !== root) {
      this.window()?.contentView.removeChildView(tab.view);
      tab.view.webContents.close();
      tab.view = undefined;
    }
    tab.root = root;
    tab.url = url.href;
    tab.loading = true;
    this.active = tab.id;
    if (tab.view) void tab.view.webContents.loadURL(url.href).catch(() => {});
    else this.ensure(tab);
    this.apply();
    this.changed();
    return { kind: 'browser' };
  }
  async action(action: string, tabId?: string, sessionId?: string) {
    if (action === 'state') return this.state();
    this.agent?.revoke();
    if (action === 'revoke') return this.state();
    if (action === 'new') {
      assert(this.tabs.length < 8, 'Close a browser tab before opening another');
      const t = { id: `browser-${uuid()}`, url: '', title: '', loading: false, root: '' };
      this.tabs.push(t);
      this.active = t.id;
    } else {
      const tab = this.tabs.find((t) => t.id === (tabId ?? this.active));
      assert(tab, 'Browser tab has closed');
      const wc = tab.view?.webContents;
      switch (action) {
        case 'share':
          assert(this.agent && this.visible && wc && sessionId && tabId === this.active, 'Select a visible website first');
          this.agent.share(wc, tab.id, sessionId);
          break;
        case 'select':
          this.active = tab.id;
          this.ensure(tab);
          break;
        case 'close':
          if (tab.view) {
            this.window()?.contentView.removeChildView(tab.view);
            wc?.close();
          }
          this.tabs = this.tabs.filter((t) => t !== tab);
          if (this.active === tab.id) this.active = this.tabs.at(-1)?.id;
          break;
        case 'back':
          if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
          break;
        case 'forward':
          if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
          break;
        case 'reload':
          wc?.reload();
          break;
        case 'external':
          if (tab.url) {
            assert(browserAllowed(tab.url, tab.root), 'Invalid browser URL');
            const u = new URL(tab.url);
            if (u.protocol === 'file:') {
              const err = await shell.openPath(fileURLToPath(u));
              assert(!err, 'Cannot open document');
            } else await shell.openExternal(u.href);
          }
          break;
        default:
          throw new Error('Unsupported browser action');
      }
    }
    this.apply();
    this.changed();
    return this.state();
  }
  close() {
    this.agent?.revoke();
    for (const t of this.tabs) t.view?.webContents.close();
    this.tabs = [];
    this.active = undefined;
  }
}
