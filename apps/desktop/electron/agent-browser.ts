import {
  BrowserWindow,
  session,
  type DownloadItem,
  type Session,
  type WebContents,
} from 'electron';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assert, uuid } from './util';
import { browserAllowed } from './browser';
import {
  scanPage,
  checkTarget,
  readOffsets,
  waitCondition,
} from '../../../packages/capabilities/src/page-surface';

type Authorize = (
  origin: string,
  access: 'read' | 'write' | 'action',
  summary: string,
) => Promise<void>;
type Grant = {
  wc: WebContents;
  tab: string;
  origin: string;
  session: string;
  timer: NodeJS.Timeout;
};
type Execution = {
  id: string;
  grant?: Grant;
  snapshot?: { key: string; wc: WebContents };
};
const maxBytes = 8 * 1024 * 1024;
const web = (url: string) => /^https?:\/\//i.test(url) && browserAllowed(url, '');
const stale = 'Browser access ended. Ask the user to share the tab again.';

// Only these built-in functions run in an isolated world. The page cannot read
// the ref table and the tool protocol accepts data, never scripts or selectors.
function perform(node: HTMLElement, action: string, value: string) {
  if (action === 'click' || action === 'download') {
    node.click();
    return;
  }
  const win = node.ownerDocument.defaultView!;
  if (node.tagName === 'SELECT') {
    const select = node as HTMLSelectElement;
    const option = Array.from(select.options).find((o) => o.label === value && !o.disabled);
    if (!option) throw Error('No matching option');
    select.selectedIndex = option.index;
  } else if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
    (node as HTMLInputElement).value = value;
  } else if (node.isContentEditable) node.textContent = value;
  else throw Error('Select a text field or dropdown');
  node.dispatchEvent(new win.Event('input', { bubbles: true }));
  node.dispatchEvent(new win.Event('change', { bubbles: true }));
}

// Stop before exposing or acting on a sign-in page in a shared session.
function requiresHandoff(doc: Document, depth = 0): boolean {
  for (const field of Array.from(
    doc.querySelectorAll('input[type=password],input[autocomplete=one-time-code]'),
  )) {
    if (
      field.getClientRects().length &&
      doc.defaultView?.getComputedStyle(field).visibility === 'visible'
    )
      return true;
  }
  return (
    depth < 4 &&
    Array.from(doc.querySelectorAll('iframe')).some(
      (frame) => !!frame.contentDocument && requiresHandoff(frame.contentDocument, depth + 1),
    )
  );
}

export class AgentBrowser {
  private grant?: Grant;
  private current?: Execution;
  private owner?: string;
  private profile?: Session;
  private pages = new Map<string, BrowserWindow>();
  private selected?: string;
  private pending?: {
    accept: (item: DownloadItem, wc: WebContents) => boolean;
    cancel: () => void;
  };
  constructor(
    readonly lite: boolean,
    private changed: () => void,
  ) {}
  get shared() {
    return this.grant?.tab ?? null;
  }
  share(wc: WebContents, tab: string, sessionId: string) {
    assert(
      !this.current && web(wc.getURL()) && !wc.isLoadingMainFrame(),
      'Open a website and finish the current task before sharing',
    );
    this.revoke();
    this.grant = {
      wc,
      tab,
      session: sessionId,
      origin: new URL(wc.getURL()).origin,
      timer: setTimeout(() => this.revoke(), 120000),
    };
    this.changed();
  }
  navigated(wc: WebContents, url: string) {
    const g = this.grant;
    if (g?.wc === wc && (!this.current?.grant || !web(url) || new URL(url).origin !== g.origin))
      this.revoke();
  }
  revoke() {
    if (!this.grant) return;
    clearTimeout(this.grant.timer);
    this.grant = undefined;
    if (this.current?.grant) this.pending?.cancel();
    this.changed();
  }
  sync(sessionId: string | undefined) {
    if (this.grant && this.grant.session !== sessionId) this.revoke();
    if (this.owner !== sessionId) {
      this.current = undefined;
      this.reset();
      this.owner = sessionId;
    }
  }
  begin(sessionId: string, id: string) {
    this.sync(sessionId);
    if (!this.lite && !this.grant) return;
    if (this.grant) clearTimeout(this.grant.timer);
    this.current = { id, grant: this.grant };
    return this.grant ? 'shared' : 'embedded';
  }
  end(id: string) {
    if (this.current?.id !== id) return;
    this.pending?.cancel();
    this.current = undefined;
    this.revoke();
  }
  private reset() {
    this.pending?.cancel();
    for (const w of this.pages.values()) w.destroy();
    this.pages.clear();
    this.selected = undefined;
    this.profile = undefined;
  }
  private valid(run: Execution) {
    assert(this.current === run && (!run.grant || run.grant === this.grant), stale);
  }
  private newPage() {
    assert(this.pages.size < 8, 'Close a browser tab first');
    if (!this.profile) {
      const profile = session.fromPartition('waven-assistant-' + uuid(), { cache: false });
      profile.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
      profile.setPermissionCheckHandler(() => false);
      profile.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !web(details.url) }));
      profile.on('will-download', (e, item, wc) => this.onDownload(e, item, wc));
      this.profile = profile;
    }
    const w = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        session: this.profile,
        sandbox: true,
        contextIsolation: true,
        webSecurity: true,
        nodeIntegration: false,
        disableDialogs: true,
        backgroundThrottling: false,
      },
    });
    const id = uuid(),
      wc = w.webContents;
    this.pages.set(id, w);
    w.on('closed', () => {
      this.pages.delete(id);
      if (this.selected === id) this.selected = [...this.pages.keys()].at(-1);
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (
        web(url) &&
        this.pages.size < 8 &&
        this.pages.has(id) &&
        this.current &&
        !this.current.grant
      ) {
        const popup = this.newPage();
        void this.pages
          .get(popup)!
          .loadURL(url)
          .catch(() => {});
      }
      return { action: 'deny' };
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    return id;
  }
  async preview(show = false) {
    const w = this.pages.get(this.selected ?? '');
    if (!w) return null;
    if (show) {
      w.show();
      return null;
    }
    const image = await w.webContents.capturePage();
    return { title: w.getTitle(), image: image.toJPEG(70).toString('base64'), ...image.getSize() };
  }
  onDownload(e: Electron.Event, item: DownloadItem, wc: WebContents) {
    if (!this.pending?.accept(item, wc)) e.preventDefault();
  }
  private expectDownload(wc: WebContents, origin: string) {
    assert(!this.pending, 'Another download is pending');
    const dir = mkdtempSync(join(tmpdir(), 'waven-export-')),
      path = join(dir, 'data');
    let item: DownloadItem | undefined;
    let fail: (e: Error) => void;
    const result = new Promise<{ name: string; bytes: Buffer }>((resolve, reject) => {
      fail = reject;
      this.pending = {
        accept: (file, source) => {
          if (
            source !== wc ||
            item ||
            !file.getURLChain().length ||
            !file.getURLChain().every((url) => web(url) && new URL(url).origin === origin) ||
            file.getTotalBytes() > maxBytes
          )
            return false;
          item = file;
          file.setSavePath(path);
          file.on('updated', () => {
            if (file.getReceivedBytes() > maxBytes) file.cancel();
          });
          file.once('done', (_e, state) => {
            item = undefined;
            try {
              assert(
                state === 'completed' && statSync(path).size <= maxBytes,
                'Incomplete or oversized download',
              );
              resolve({ name: file.getFilename(), bytes: readFileSync(path) });
            } catch {
              reject(Error('Download failed or exceeded 8 MiB'));
            }
          });
          return true;
        },
        cancel: () => {
          item?.cancel();
          fail(Error('Download stopped. Verify before repeating the export.'));
        },
      };
    });
    const timeout = setTimeout(() => this.pending?.cancel(), 20000);
    void result.catch(() => {});
    return {
      result,
      dispose: () => {
        clearTimeout(timeout);
        this.pending?.cancel();
        this.pending = undefined;
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      },
    };
  }
  async execute(
    id: string,
    action: string,
    a: Record<string, unknown>,
    approve: Authorize,
  ): Promise<any> {
    const run = this.current;
    assert(run?.id === id, stale);
    this.valid(run);
    const shared = run.grant;
    if (['open', 'tab', 'close'].includes(action)) {
      assert(!shared, 'Only the shared tab is authorized');
      run.snapshot = undefined;
      if (action === 'close') {
        this.reset();
        return { closed: true };
      }
      if (action === 'open') {
        assert(typeof a.url === 'string' && web(a.url), 'Use a valid HTTP(S) URL');
        await approve(new URL(a.url).origin, 'read', 'Open page');
        this.valid(run);
        if (!this.selected || a.newTab === true) this.selected = this.newPage();
        const w = this.pages.get(this.selected)!;
        const timeout = setTimeout(() => {
          if (!w.isDestroyed()) w.webContents.stop();
        }, 15000);
        try {
          await w.loadURL(a.url);
        } catch {
          throw Error('Could not open page');
        } finally {
          clearTimeout(timeout);
        }
      } else {
        assert(typeof a.tabId === 'string' && this.pages.has(a.tabId), 'Unknown assistant tab');
        if (a.close === true) {
          assert(this.pages.size > 1, 'Use browser_close to close the last tab');
          this.pages.get(a.tabId)!.destroy();
        } else this.selected = a.tabId;
      }
      action = 'inspect';
    }
    this.valid(run);
    const wc = shared?.wc ?? this.pages.get(this.selected ?? '')?.webContents;
    assert(wc && !wc.isDestroyed(), 'Open a page first');
    if (wc.isLoadingMainFrame())
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wc.off('did-stop-loading', done);
          resolve();
        };
        const timer = setTimeout(done, 8000);
        wc.once('did-stop-loading', done);
      });
    this.valid(run);
    assert(!wc.isDestroyed() && web(wc.getURL()), 'Open a website first');
    const origin = new URL(wc.getURL()).origin;
    assert(!shared || origin === shared.origin, stale);
    const guard = () => {
      this.valid(run);
      assert(
        !wc.isDestroyed() && web(wc.getURL()) && new URL(wc.getURL()).origin === origin,
        stale,
      );
    };
    await approve(origin, 'read', 'Read page');
    const evaluate = async (code: string) => {
      guard();
      const handoff = shared
        ? 'if((' + requiresHandoff.toString() + ')(document))return {needsHandoff:true};'
        : '';
      const result = await wc.executeJavaScriptInIsolatedWorld(995, [
        {
          code:
            '(()=>{if(location.origin!==' +
            JSON.stringify(origin) +
            ')throw Error("Page changed");' +
            handoff +
            code +
            '})()',
        },
      ]);
      guard();
      if (result?.needsHandoff) {
        this.revoke();
        throw Error('Sign in manually, then share the tab again. Access has been revoked.');
      }
      return result;
    };
    const inspect = async (match?: string) => {
      run.snapshot = undefined;
      const opts = { origin, key: uuid(), ...readOffsets(a), match };
      const snapshot = await evaluate(
        'const data=(' +
          scanPage.toString() +
          ')(' +
          JSON.stringify(opts) +
          ');globalThis.__wavenRefs=data.refs;return data.snapshot',
      );
      run.snapshot = { key: opts.key, wc };
      return shared
        ? snapshot
        : {
            ...snapshot,
            tabId: this.selected,
            tabs: [...this.pages.keys()].map((id) => ({ id, current: id === this.selected })),
          };
    };
    if (action === 'inspect') return inspect();
    if (action === 'scroll') {
      assert(
        typeof a.pixels === 'number' && Number.isFinite(a.pixels) && Math.abs(a.pixels) <= 1200,
        'Invalid scroll',
      );
      await evaluate('window.scrollBy({top:' + a.pixels + ',behavior:"instant"})');
      return inspect();
    }
    const condition =
      action === 'wait' || a.waitFor !== undefined
        ? waitCondition(action === 'wait' ? a.text : a.waitFor, a.timeoutMs)
        : undefined;
    if (action !== 'wait') {
      assert(
        ['click', 'download', 'fill'].includes(action) &&
          typeof a.ref === 'string' &&
          /^[a-f0-9-]{1,48}$/.test(a.ref),
        'Invalid browser action',
      );
      assert(
        action !== 'fill' || (typeof a.text === 'string' && a.text.length <= 4000),
        'Invalid text',
      );
      // A WebContents can outlive the turn. The isolated DOM table alone is
      // insufficient to authorize a ref from a previous grant on the same page.
      const token = run.snapshot;
      const ref = a.ref;
      const checkRef = () =>
        assert(
          token && token.wc === wc && run.snapshot === token && ref.startsWith(token.key + '-'),
          'Stale control. Inspect again.',
        );
      checkRef();
      const target =
        'const node=globalThis.__wavenRefs?.[' +
        JSON.stringify(a.ref) +
        '];const descriptor=(' +
        checkTarget.toString() +
        ')(node);';
      const before = await evaluate(target + 'return descriptor');
      await approve(origin, 'action', action + ' ' + before.label);
      if (condition) {
        const state = await evaluate(
          'return (' +
            scanPage.toString() +
            ')(' +
            JSON.stringify({ origin, key: 'before', match: condition.text }) +
            ').snapshot.matched',
        );
        assert(!state, 'Expected text already visible. Did not click.');
      }
      guard();
      checkRef();
      run.snapshot = undefined;
      const download = action === 'download' ? this.expectDownload(wc, origin) : undefined;
      try {
        await evaluate(
          target +
            'if(JSON.stringify(descriptor)!==' +
            JSON.stringify(JSON.stringify(before)) +
            ')throw Error("Target changed");globalThis.__wavenRefs={};(' +
            perform.toString() +
            ')(node,' +
            JSON.stringify(action) +
            ',' +
            JSON.stringify(a.text ?? '') +
            ')',
        );
        if (download) {
          const file = await download.result;
          guard();
          return file;
        }
      } finally {
        download?.dispose();
      }
    }
    if (condition) {
      const deadline = Date.now() + condition.timeout;
      do {
        const state = await inspect(condition.text);
        if (state.matched) return { ...state, evidence: 'observed' };
        await delay(130);
      } while (Date.now() < deadline);
      throw Error('Wait timed out. Outcome unknown. Inspect before retrying any action.');
    }
    return {
      ...(await inspect()),
      evidence: 'dispatched',
      warning: 'Action dispatched only. Verify the result before reporting success.',
    };
  }
}
