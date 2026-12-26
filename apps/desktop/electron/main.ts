import { CanvasWorkspace } from './canvas';
import { initialWindow, WindowPrompts } from './window-layout';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  ipcMain,
  dialog,
  shell,
  protocol,
  net,
  Notification,
  powerMonitor,
  screen,
} from 'electron';
import { join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import { Host, HOST_COMMANDS, type NativeActions } from './host';
import { Credentials, Keychain } from './credentials';
import { AgentBrowser } from './agent-browser';
import { EmbeddedBrowser, resolveLink } from './browser';
import { Terminals } from './terminal';
import { Updates } from './updates';
import { cleanupInstalledUpdate, windowsUpdateCacheDir } from './windows-update-cache';
import { assert, privateDir, inside, hash } from './util';
import { commandsAllowed } from './skills';

const directory = dirname(fileURLToPath(import.meta.url));
const info = JSON.parse(readFileSync(join(directory, 'build-info.json'), 'utf8')) as {
  preview: boolean;
  lite?: boolean;
  updates: boolean;
  version: string;
  updateFeedUrl?: string | null;
  updateSigned?: boolean;
};
const resources = app.isPackaged
  ? join(process.resourcesPath, 'runtime')
  : resolve(directory, '../resources');
const uiRoot = resolve(directory, '../dist');
const development = !app.isPackaged && process.env.DLOW_ELECTRON_DEV === '1';
const dataDir =
  process.env.DLOW_PET_DATA_DIR ??
  join(
    app.getPath('appData'),
    info.preview ? 'com.dlow.pet-agent.electron-preview' : 'com.dlow.pet-agent',
  );
privateDir(dataDir);
app.setPath('userData', join(dataDir, 'electron'));
privateDir(app.getPath('userData'));
app.setName(info.preview ? 'Waven Preview' : 'Waven');
app.setAppUserModelId(info.preview ? 'com.dlow.pet-agent.electron-preview' : 'com.dlow.pet-agent');
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dlow',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);
let host: Host;
let tray: Tray;
let quitting = false;
let confirmingQuit = false;
let discardConfirmed = false;
const unsaved = new Map<number, Set<'office' | 'workspace'>>();
const windows = new Map<string, BrowserWindow>();
const prompts = new WindowPrompts();
function trustedURL(value: string) {
  try {
    const u = new URL(value);
    return development
      ? u.origin === 'http://127.0.0.1:1420' && u.pathname === '/'
      : u.protocol === 'dlow:' && u.hostname === 'app' && u.pathname === '/index.html';
  } catch {
    return false;
  }
}
function send(name: string, payload?: unknown) {
  for (const win of windows.values())
    if (!win.isDestroyed()) win.webContents.send(`dlow:${name}`, payload ?? null);
}
function workbench() {
  return windows.get('workbench');
}
const agentBrowser = new AgentBrowser(info.lite === true, () => send('browser-changed'));
const browser = new EmbeddedBrowser(workbench, () => send('browser-changed'), agentBrowser);
const canvas = new CanvasWorkspace(workbench);
const terminals = new Terminals(resources, dataDir, (owner, event) => {
  const win = [...windows.values()].find((w) => w.webContents.id === owner);
  if (win && !win.isDestroyed()) win.webContents.send('dlow:terminal-event', event);
});
let updates: Updates;
function createWindow(kind: string) {
  assert(['workbench', 'panel', 'pet'].includes(kind), 'Unknown window');
  const current = windows.get(kind);
  if (current && !current.isDestroyed()) {
    if (current.isMinimized()) current.restore();
    if (!current.isVisible()) current.show();
    current.focus();
    return current;
  }
  const pet = kind === 'pet',
    panel = kind === 'panel';
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const win = new BrowserWindow({
    title: panel ? 'Waven · 随手聊 / Quick chat' : 'Waven',
    icon: join(resources, 'icon.png'),
    ...(pet ? { width: 260, height: 420, minWidth: 260, minHeight: 420 } : initialWindow(area, panel)),
    frame: !pet,
    ...(!pet && process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 17 } }
      : {}),
    ...(!pet && process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: '#193c47',
            height: 48,
          },
        }
      : {}),
    transparent: pet,
    hasShadow: !pet,
    alwaysOnTop: pet,
    skipTaskbar: pet,
    resizable: !pet,
    show: false,
    backgroundColor: pet ? '#00000000' : '#e6f6fa',
    webPreferences: {
      preload: join(directory, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
    },
  });
  windows.set(kind, win);
  if (!pet) {
    const refreshPrompts = () => {
      if (!quitting && prompts.pending) send('host-changed', null);
    };
    win.on('show', refreshPrompts);
    win.on('hide', refreshPrompts);
    win.on('minimize', refreshPrompts);
    win.on('restore', refreshPrompts);
  }
  const ownerId = win.webContents.id;
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!trustedURL(url)) e.preventDefault();
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!trustedURL(url)) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => {
    unsaved.delete(ownerId);
    terminals.closeOwner(ownerId);
  });
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) unsaved.delete(ownerId);
  });
  win.webContents.on('will-prevent-unload', (event) => {
    if (!quitting) return;
    if (discardConfirmed) {
      event.preventDefault();
      return;
    }
    // A final keystroke may have arrived after the quit preflight.
    quitting = false;
    updates.cancelInstall();
    createWindow(kind);
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (kind === 'workbench') { agentBrowser.revoke(); browser.layout(null, false); }
    }
  });
  win.on('closed', () => {
    unsaved.delete(ownerId);
    terminals.closeOwner(ownerId);
    windows.delete(kind);
  });
  win.once('ready-to-show', () => {
    if (!pet) win.show();
  });
  const url = development
    ? `http://127.0.0.1:1420/?view=${kind}`
    : `dlow://app/index.html?view=${kind}`;
  void win.loadURL(url);
  return win;
}
async function openPath(path: string) {
  const error = await shell.openPath(path);
  assert(!error, 'Cannot open this path with its default application');
}
const native: NativeActions = {
  browser: agentBrowser,
  async confirmComputer(language, signal) {
    if (signal.aborted || quitting) return false;
    const panel = windows.get('panel');
    const owner = panel?.isFocused() ? panel : createWindow('workbench');
    if (owner.isMinimized()) owner.restore();
    owner.focus();
    const zh = language === 'zh';
    const result = await dialog.showMessageBox(owner, {
      type: 'warning',
      title: zh ? 'Waven · 电脑控制' : 'Waven · Computer Use',
      message: zh ? '允许本次任务查看屏幕并控制电脑吗？' : 'Allow this task to view your screen and control your computer?',
      detail: zh
        ? '任务可以操作应用、访问文件和网络。截图将发送给当前模型服务并随对话保存。\n\n授权仅限本次任务，停止任务即可撤销。请在 2 分钟内选择，超时将拒绝访问。'
        : 'This task can operate apps and access files and the network. Screenshots are sent to your model provider and saved in this conversation.\n\nAccess ends when this task stops. Respond within 2 minutes or access will be denied.',
      buttons: zh ? ['拒绝', '允许本次任务'] : ['Deny', 'Allow this task'],
      defaultId: 0, cancelId: 0, noLink: true, signal,
    });
    return !signal.aborted && result.response === 1;
  },
  async choose(kind) {
    const options: Electron.OpenDialogOptions = {
      properties:
        kind === 'workspace' || kind === 'skill-folder'
          ? ['openDirectory']
          : kind === 'files'
            ? ['openFile', 'multiSelections']
            : ['openFile'],
      ...(kind === 'files'
        ? {
            filters: [
              {
                name: 'Documents and images',
                extensions: [
                  'txt',
                  'md',
                  'csv',
                  'json',
                  'docx',
                  'xlsx',
                  'pptx',
                  'pdf',
                  'png',
                  'jpg',
                  'jpeg',
                  'webp',
                ],
              },
            ],
          }
        : kind === 'office'
          ? { filters: [{ name: 'Word · Excel · PowerPoint · PDF', extensions: ['docx', 'xlsx', 'pptx', 'pdf'] }] }
        : kind === 'feedback'
          ? { filters: [{ name: 'Word · PDF', extensions: ['docx', 'pdf'] }] }
        : kind === 'skill-zip'
          ? { filters: [{ name: 'Skill ZIP', extensions: ['zip'] }] }
          : {}),
    };
    const selected = await dialog.showOpenDialog(options);
    return selected.canceled ? [] : selected.filePaths;
  },
  openPath,
  async savePath(name) {
    const result = await dialog.showSaveDialog({ defaultPath: name });
    return result.canceled ? null : (result.filePath ?? null);
  },
  async dispatch(name, a, owner) {
    if (name.startsWith('terminal_')) {
      assert(owner, 'Terminal requires a product window');
      if (name === 'terminal_open') {
        const w = host.store.workspace(a.sessionId);
        assert(
          commandsAllowed(host.settings.get(), w),
          'Enable local commands before opening a terminal',
        );
        const cwd = w?.root ?? join(dataDir, 'agent-workspace');
        privateDir(cwd);
        return terminals.open(owner, a.terminalId, cwd, a.cols, a.rows);
      }
      return terminals.action(owner, name, a);
    }
    if (['get_update_status', 'check_update', 'download_update', 'install_update'].includes(name))
      return updates.action(name);
    switch (name) {
      case 'canvas_state': return canvas.state();
      case 'canvas_navigate': return canvas.navigate(a.path);
      case 'canvas_clear': await canvas.clear(); return;
      case 'canvas_connect': createWindow('workbench'); return canvas.connect(a.connection,a.theme==='dark'?'dark':'light');
      case 'canvas_tool': return canvas.tool(a.name,a.input);
      case 'canvas_file': return canvas.file(a.key);
      case 'canvas_layout': canvas.layout(a.bounds??undefined,a.visible===true); if(a.theme==='light'||a.theme==='dark')await canvas.setTheme(a.theme); return;
      case 'embedded_browser_action':
        if (a.action === 'share') {
          assert(owner === workbench()?.webContents.id && a.sessionId === host.store.get('activeSessionId') &&
            !host.busy(), 'Finish the current task before sharing');
          assert(host.settings.get().capabilities.browser, 'Enable the browser capability in Settings first');
        }
        return browser.action(a.action, a.id, a.sessionId);
      case 'embedded_browser_layout':
        browser.layout(a.bounds, a.visible);
        return;
      case 'open_external_url': await shell.openExternal(a.url); return;
      case 'open_chat_link': {
        const root = host.store.workspace(a.sessionId)?.root ?? join(dataDir, 'agent-workspace');
        privateDir(root);
        const url = resolveLink(root, a.href);
        if (a.external || (url.protocol === 'file:' && !/\.html?$/i.test(url.pathname))) {
          if (url.protocol === 'file:') await openPath(fileURLToPath(url));
          else await shell.openExternal(url.href);
          return { kind: 'external' };
        }
        createWindow('workbench');
        return browser.open(url, root, a.replace === true);
      }
      case 'open_window':
        assert(['panel', 'workbench'].includes(a.kind), 'Unknown window');
        createWindow(a.kind);
        return;
      case 'set_pet_visible': {
        assert(typeof a.visible === 'boolean', 'Invalid visibility');
        const win = windows.get('pet') ?? createWindow('pet');
        a.visible ? win.show() : win.hide();
        return;
      }
      case 'set_pet_passthrough':
        assert(typeof a.enabled === 'boolean', 'Invalid cursor setting');
        windows.get('pet')?.setIgnoreMouseEvents(a.enabled, { forward: true });
        return;
      case 'window_drag': {
        assert(
          owner && windows.get('pet')?.webContents.id === owner,
          'Only the character window can be dragged',
        );
        const win = windows.get('pet')!;
        assert(a.action === 'begin' || a.action === 'move', 'Unknown drag action');
        if (a.action === 'begin') {
          drag = { start: screen.getCursorScreenPoint(), position: win.getPosition() };
        } else if (drag) {
          const cursor = screen.getCursorScreenPoint();
          win.setPosition(
            drag.position[0] + cursor.x - drag.start.x,
            drag.position[1] + cursor.y - drag.start.y,
          );
        }
        return;
      }
      case 'quit_app':
        assert(!host.busy() && host.pendingChanges === 0, 'Stop the current task before quitting');
        app.quit();
        return;
      default:
        throw new Error('Unknown native command');
    }
  },
};
let drag: { start: { x: number; y: number }; position: number[] } | undefined;
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (host) createWindow('workbench');
  });
  app
    .whenReady()
    .then(async () => {
      const icon = nativeImage.createFromPath(join(resources, 'icon.png'));
      assert(!icon.isEmpty(), 'Cannot load the Waven application icon');
      if (process.platform === 'darwin') {
        const dockIcon = nativeImage.createFromPath(join(resources, 'app-icon.png'));
        assert(!dockIcon.isEmpty(), 'Cannot load the Waven Dock icon');
        app.dock?.setIcon(dockIcon);
      }
      protocol.handle('dlow', async (request) => {
        try {
          const url = new URL(request.url);
          assert(url.hostname === 'app' && !url.username && !url.password, 'Invalid app origin');
          const path = inside(uiRoot, join(uiRoot, decodeURIComponent(url.pathname)));
          return net.fetch(pathToFileURL(path).href);
        } catch {
          return new Response('Not found', { status: 404 });
        }
      });
      const ses = (await import('electron')).session.defaultSession;
      ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      ses.webRequest.onHeadersReceived((details, callback) => {
        const csp = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self'; connect-src ${development ? "'self' ws://127.0.0.1:1420" : "'self'"}; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
        callback({
          responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] },
        });
      });
      host = new Host(
        dataDir,
        resources,
        info.version,
        native,
        new Credentials(
          dataDir,
          new Keychain((info.preview ? 'com.dlow.pet-agent.electron-preview' : 'com.dlow.pet-agent') + (process.env.DLOW_PET_DATA_DIR ? '.profile-' + hash(resolve(dataDir)).slice(0,16) : '')),
        ),
      );
      host.on('office-preview', (owner, payload) => {
        const target = [...windows.values()].find((w) => !w.isDestroyed() && w.webContents.id === owner);
        target?.webContents.send('dlow:office-preview', payload);
      });
      for (const name of ['host-changed', 'domain-event'])
        host.on(name, (payload) => send(name, payload));
      void host.account.restore(host.settings).then(() => host.changed()).catch(() => {});
      const envFeedUrl = process.env.DLOW_UPDATE_FEED_URL?.trim() || null;
      const updateFeedUrl = envFeedUrl ?? info.updateFeedUrl ?? null;
      const allowUpdateInRuntime =
        Boolean(updateFeedUrl) &&
        (Boolean(envFeedUrl) || (app.isPackaged && info.updates && !info.preview));
      const updateMode = !allowUpdateInRuntime
        ? 'disabled'
        : process.platform === 'win32'
          ? app.isPackaged
            ? 'auto'
            : 'manual-download'
          : process.platform === 'darwin' && info.updateSigned === true && app.isPackaged
            ? 'auto'
            : 'manual-download';
      const windowsCacheDir = process.platform === 'win32' && updateMode === 'auto' && !info.preview
        ? windowsUpdateCacheDir() : undefined;
      if (windowsCacheDir && !process.env.DLOW_PET_DATA_DIR) {
        void cleanupInstalledUpdate(windowsCacheDir, info.version);
      }
      updates = new Updates({
        windowsCacheDir,
        version: info.version,
        enabled: allowUpdateInRuntime,
        feedUrl: updateFeedUrl,
        mode: updateMode,
        allowInsecureLocal: Boolean(envFeedUrl),
        changed: (status) => send('app-update', status),
        beforeInstall: () => {
          assert(!unsaved.size, 'Save documents before updating');
          return host.prepareUpdateInstall();
        },
        installFailed: () => host.cancelUpdateInstall(),
        openExternal: (url) => shell.openExternal(url),
      });
      updates.startBackgroundChecks();
      ipcMain.handle('dlow:command', async (event, name, args) => {
        assert(
          [...windows.values()].some(
            (w) => !w.isDestroyed() && w.webContents.id === event.sender.id,
          ) &&
            event.senderFrame === event.sender.mainFrame &&
            trustedURL(event.senderFrame.url),
          'Untrusted desktop IPC sender',
        );
        if (name === 'document_guard') {
          const id = event.sender.id;
          assert((args?.kind === 'office' || args?.kind === 'workspace') && typeof args.dirty === 'boolean',
            'Invalid editor state');
          const guards = unsaved.get(id) ?? new Set();
          if (args.dirty) guards.add(args.kind);
          else guards.delete(args.kind);
          if (guards.size) unsaved.set(id, guards);
          else unsaved.delete(id);
          return;
        }
        if (name === 'set_window_surface') {
          assert(args && typeof args.color === 'string' && /^#[0-9a-f]{6}$/i.test(args.color), 'Invalid window surface');
          const symbolColor =
            typeof args.symbolColor === 'string' && /^#[0-9a-f]{6}$/i.test(args.symbolColor)
              ? args.symbolColor
              : undefined;
          const owner = [...windows.values()].find(w => w.webContents.id === event.sender.id)!;
          if (owner !== windows.get('pet')) {
            owner.setBackgroundColor(args.color);
            if (process.platform === 'win32' && symbolColor) {
              owner.setTitleBarOverlay({
                color: '#00000000',
                symbolColor,
                height: 48,
              });
            }
          }
          return;
        }
        assert(typeof name === 'string' && HOST_COMMANDS.has(name), 'Unknown desktop command');
        assert(
          (name === 'office_action' && args?.bytes instanceof Uint8Array
            ? args.bytes.byteLength <= 24 * 1024 * 1024 && JSON.stringify({...args, bytes: undefined}).length <= 128 * 1024
            : JSON.stringify(args ?? {}).length <= 12 * 1024 * 1024),
          'Command payload exceeds limit',
        );
        try {
          const result = await host.command(name, args ?? {}, event.sender.id);
          if (name !== 'get_snapshot') return result;
          const interactive = [windows.get('workbench'), windows.get('panel')]
            .filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
            .map((w) => ({
              id: w.webContents.id,
              visible: w.isVisible() && !w.isMinimized(),
              focused: w.isFocused(),
            }));
          return prompts.forWindow(result, interactive, event.sender.id);
        } catch (error) {
          throw new Error(error instanceof Error ? error.message : 'Desktop operation failed');
        }
      });
      tray = new Tray(icon);
      tray.setToolTip(app.getName());
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '工作台 / Workbench', click: () => createWindow('workbench') },
          { label: '随手聊 / Quick chat', click: () => createWindow('panel') },
          { type: 'separator' },
          { label: '退出 / Quit', click: () => app.quit() },
        ]),
      );
      tray.on('click', () => createWindow('workbench'));
      createWindow('workbench');
      const deliver = () => {
        try {
          host.automations.tick();
          const due = host.store.claimDue();
          for (const reminder of due)
            if (Notification.isSupported())
              new Notification({ title: 'Waven · 提醒 / Reminder', body: reminder.title }).show();
          if (due.length) host.changed();
        } catch {
          send('quit-blocked', 'Cannot check reminders');
        }
      };
      const reminderTimer = setInterval(deliver, 1000);
      reminderTimer.unref();
      powerMonitor.on('resume', () => {
        deliver();
        updates.onResume();
      });
      host.on('automation-notification', (result) => {
        if (!Notification.isSupported()) return;
        const notification = new Notification({ title: 'Waven · 自动任务 / Automation', body: `${result.name}: ${result.status}${result.stagedSkillsCount ? ` · 待签收技能 / Pending skills: ${result.stagedSkillsCount}` : ''}` });
        notification.on('click', () => { void host.command('select_session', { id: result.sessionId }); createWindow('workbench'); });
        notification.show();
      });
      deliver();
      app.on('activate', () => { if (!quitting) createWindow('workbench'); });
      app.on('before-quit', (event) => {
        if (quitting) return;
        if (confirmingQuit) {
          event.preventDefault();
          return;
        }
        if (host.busy() || host.pendingChanges > 0) {
          event.preventDefault();
          updates.cancelInstall();
          send('quit-blocked');
          createWindow('workbench');
          return;
        }
        discardConfirmed = false;
        if (unsaved.size) {
          const edit = [...windows].find(([, win]) => !win.isDestroyed() && unsaved.has(win.webContents.id));
          const zh = host.settings.get().language === 'zh';
          confirmingQuit = true;
          try {
            discardConfirmed = dialog.showMessageBoxSync({
              type: 'warning',
              title: 'Waven',
              message: zh ? '仍有未保存的编辑，确定退出吗？' : 'Quit with unsaved edits?',
              detail: zh
                ? '所有窗口中未保存的修改、笔记和待审建议将丢失。已保存的版本会保留。'
                : 'Unsaved edits, notes and pending suggestions in all windows will be lost. Saved versions will remain.',
              buttons: zh ? ['返回编辑', '放弃并退出'] : ['Keep editing', 'Discard and quit'],
              defaultId: 0, cancelId: 0, noLink: true,
            }) === 1;
          } finally {
            confirmingQuit = false;
          }
          if (!discardConfirmed) {
            event.preventDefault();
            updates.cancelInstall();
            if (edit) createWindow(edit[0]);
            return;
          }
        }
        quitting = true;
      });
      // A renderer may veto closing. Keep IPC, SQLite and the runtime alive
      // until all windows have actually agreed to quit.
      app.on('will-quit', () => {
        clearInterval(reminderTimer);
        updates.dispose();
        browser.close();
        agentBrowser.sync(undefined);
        terminals.close();
        host.close();
      });
    })
    .catch((error) => {
      dialog.showErrorBox(
        'Waven',
        error instanceof Error ? error.message : 'Cannot start application',
      );
      app.exit(1);
    });
}
