import type {
  Browser,
  BrowserContext,
  BrowserServer,
  ElementHandle,
  Page,
  Download,
} from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { scanPage, checkTarget, readOffsets, waitCondition } from './page-surface.ts';

export type HostBridge = (
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<any>;

/** An app-owned browser session. It never attaches to the user's normal Chrome profile. */
export class ManagedBrowser {
  private server?: BrowserServer;
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private references = new Map<string, ElementHandle>();
  private tabs = new Map<Page, string>();
  private receive?: (page: Page, download: Download) => boolean;
  private owner?: string;
  async bindSession(id: string) {
    if (this.owner !== id) {
      await this.dispose();
      this.owner = id;
    }
    this.invalidateReferences();
  }
  private track(page: Page) {
    if (this.tabs.has(page)) return;
    if (this.tabs.size >= 8 || (this.tabs.size && this.options.registerProcess)) {
      void page.close().catch(() => {});
      return;
    }
    this.tabs.set(page, randomUUID());
    page.on('dialog', (d) => {
      void d.dismiss().catch(() => {});
    });
    page.on('download', (d) => {
      if (!this.receive?.(page, d)) void d.cancel().catch(() => {});
    });
    page.on('framenavigated', (frame) => {
      if (page === this.page && frame === page.mainFrame()) this.invalidateReferences();
    });
    page.on('close', () => {
      this.tabs.delete(page);
      if (this.page === page) {
        this.invalidateReferences();
        this.page = [...this.tabs.keys()].at(-1);
      }
    });
  }
  private closing?: Promise<void>;
  private opening?: Promise<Page>;

  constructor(
    private bridge: HostBridge,
    private options: {
      headless?: boolean;
      resourceDir?: string;
      registerProcess?: (pid: number) => Promise<void>;
    } = {},
  ) {}

  private async ensure(signal?: AbortSignal): Promise<Page> {
    if (this.opening) return this.opening;
    this.opening = this.start(signal);
    try {
      return await this.opening;
    } finally {
      this.opening = undefined;
    }
  }

  private async start(signal?: AbortSignal): Promise<Page> {
    signal?.throwIfAborted();
    if (this.closing) await this.closing;
    if (this.page && !this.page.isClosed()) return this.page;
    if (this.server) await this.dispose();
    const { chromium } = await import('playwright-core');
    try {
      const resourceDir =
        this.options.resourceDir ??
        process.env.DLOW_PET_RESOURCE_DIR ??
        dirname(fileURLToPath(import.meta.url));
      const metadata = JSON.parse(
        readFileSync(resolve(resourceDir, 'browser-runtime.json'), 'utf8'),
      );
      const executable = resolve(resourceDir, 'browser-runtime', metadata.executable);
      if (!existsSync(executable)) throw new Error('The bundled browser executable is missing');
      this.server = await chromium.launchServer({
        executablePath: executable,
        chromiumSandbox: true,
        headless: this.options.headless ?? false,
        host: '127.0.0.1',
        port: 0,
        timeout: 20_000,
      });
      const pid = this.server.process().pid!;
      if (this.options.registerProcess) await this.options.registerProcess(pid);
      else await this.bridge('register_browser_process', { pid }, signal);
      this.browser = await chromium.connect(this.server.wsEndpoint(), { timeout: 10_000 });
      this.context = await this.browser.newContext({
        acceptDownloads: !this.options.registerProcess,
        viewport: { width: 1280, height: 800 },
      });
      this.context.setDefaultTimeout(12_000);
      this.page = await this.context.newPage();
      this.track(this.page);
      this.context.on('page', (page) => this.track(page));
      return this.page;
    } catch (error) {
      await this.dispose();
      throw new Error(
        `Cannot start the built-in browser. Reinstall the complete DLOWAPI application. ${
          error instanceof Error
            ? error.message
                .split('\n', 1)[0]
                .replace(/wss?:\/\/\S+/g, '[local transport]')
                .slice(0, 160)
            : ''
        }`,
      );
    }
  }

  private invalidateReferences(): void {
    for (const handle of this.references.values()) void handle.dispose().catch(() => {});
    this.references.clear();
  }

  /** Host-only UI browser. A separate instance is never exposed as an agent tool. */
  async prepareForUser(): Promise<{ pid: number }> {
    if (!this.options.registerProcess) throw new Error('This browser belongs to the assistant');
    await this.ensure();
    return { pid: this.server!.process().pid! };
  }

  async navigateForUser(url: string): Promise<void> {
    if (!this.options.registerProcess) throw new Error('This browser belongs to the assistant');
    const target = new URL(url);
    if (
      !['http:', 'https:', 'file:'].includes(target.protocol) ||
      target.username ||
      target.password
    )
      throw new Error('Use a website address or a local document');
    const page = this.page;
    if (!page || page.isClosed()) throw new Error('Open the browser window again');
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  }

  /** Direct human input, available only on the isolated manual browser instance. */
  async interactForUser(input: Record<string, unknown>): Promise<void> {
    if (!this.options.registerProcess) throw new Error('This browser belongs to the assistant');
    const page = this.page;
    if (!page || page.isClosed()) throw new Error('No browser page is open');
    switch (input.action) {
      case 'resize': {
        const width = Number(input.width),
          height = Number(input.height);
        if (
          ![width, height].every(Number.isInteger) ||
          width < 320 ||
          width > 1920 ||
          height < 240 ||
          height > 1600
        )
          throw Error('Invalid browser size');
        await page.setViewportSize({ width, height });
        break;
      }
      case 'click': {
        const x = Number(input.x),
          y = Number(input.y);
        if (![x, y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1))
          throw Error('Invalid browser coordinates');
        const viewport = page.viewportSize()!;
        await page.mouse.click(x * viewport.width, y * viewport.height);
        break;
      }
      case 'scroll': {
        const x = Number(input.x),
          y = Number(input.y);
        if (![x, y].every((value) => Number.isFinite(value) && Math.abs(value) <= 2000))
          throw Error('Invalid browser scroll');
        await page.mouse.wheel(x, y);
        break;
      }
      case 'text': {
        if (typeof input.text !== 'string' || input.text.length > 10000)
          throw Error('Invalid browser text');
        await page.keyboard.insertText(input.text);
        break;
      }
      case 'key': {
        const key = String(input.key);
        if (
          !/^(?:(?:Control|Meta|Alt|Shift)\+)*(?:Enter|Tab|Backspace|Delete|Escape|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|[a-z])$/.test(
            key,
          )
        )
          throw Error('Invalid browser key');
        await page.keyboard.press(key);
        break;
      }
      case 'back':
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 });
        break;
      case 'forward':
        await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 });
        break;
      case 'reload':
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
        break;
      default:
        throw Error('Unsupported browser action');
    }
  }

  async showForUser(): Promise<void> {
    const page = this.page;
    if (!page || page.isClosed()) throw new Error('No browser page is open');
    const cdp = await page.context().newCDPSession(page);
    try {
      const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
      if (bounds.windowState === 'minimized')
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    } finally {
      await cdp.detach();
    }
    await page.bringToFront();
  }

  async open(url: string, signal?: AbortSignal, newTab = false): Promise<Record<string, unknown>> {
    const target = new URL(url);
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password)
      throw new Error('Use an HTTP(S) URL without embedded credentials');
    await this.bridge(
      'request_approval',
      {
        capability: 'browser',
        origin: target.origin,
        access: 'read',
        summary: `Open: ${target.origin}`,
      },
      signal,
    );
    let page = await this.ensure(signal);
    if (newTab && page.url() !== 'about:blank') {
      if (this.tabs.size >= 8) throw Error('Close a browser tab first');
      page = await this.context!.newPage();
      this.track(page);
      this.page = page;
      this.invalidateReferences();
    }
    const abort = () => {
      void this.dispose();
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      signal?.throwIfAborted();
      return await this.inspect(signal);
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async tab(tabId: string, signal?: AbortSignal, close = false) {
    const selected = [...this.tabs].find(([, id]) => id === tabId)?.[0];
    if (!selected) throw Error('Unknown assistant tab');
    this.invalidateReferences();
    if (close) {
      if (this.tabs.size === 1) throw Error('Use browser_close to close the last tab');
      await selected.close();
    } else this.page = selected;
    const page = this.page!;
    await page.bringToFront();
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 });
    return this.inspect(signal);
  }

  private async authorizeRead(page: Page, signal?: AbortSignal) {
    const url = new URL(page.url());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      throw Error('Open an HTTP(S) page first');
    await this.bridge(
      'request_approval',
      { capability: 'browser', origin: url.origin, access: 'read', summary: 'Read page' },
      signal,
    );
    signal?.throwIfAborted();
    if (this.page !== page || new URL(page.url()).origin !== url.origin)
      throw Error('Page changed during authorization');
    return url.origin;
  }
  async inspect(
    signal?: AbortSignal,
    args: Record<string, unknown> = {},
    match?: string,
  ): Promise<Record<string, unknown>> {
    const page = await this.ensure(signal);
    const origin = await this.authorizeRead(page, signal);
    this.invalidateReferences();
    const bundle = await page.evaluateHandle(scanPage, {
      origin,
      key: randomUUID(),
      ...readOffsets(args),
      match,
    });
    try {
      const snapshot = await bundle.evaluate((data) => data.snapshot);
      const refs = await bundle.getProperty('refs');
      try {
        for (const [key, value] of await refs.getProperties()) {
          const element = value.asElement();
          if (element) this.references.set(key, element);
        }
      } finally {
        await refs.dispose();
      }
      signal?.throwIfAborted();
      if (this.page !== page || new URL(page.url()).origin !== origin)
        throw Error('Page changed during inspection');
      return {
        ...snapshot,
        tabId: this.tabs.get(page),
        tabs: [...this.tabs].map(([p, id]) => ({ id, current: p === page })),
      };
    } finally {
      await bundle.dispose();
    }
  }

  async wait(text: string, timeoutMs?: number, signal?: AbortSignal) {
    const { timeout } = waitCondition(text, timeoutMs);
    const page = await this.ensure(signal);
    const origin = await this.authorizeRead(page, signal);
    const deadline = Date.now() + timeout;
    do {
      signal?.throwIfAborted();
      if (this.page !== page || new URL(page.url()).origin !== origin)
        throw Error('Page changed while waiting. Inspect again.');
      const matched = await page
        .evaluate(scanPage, { origin, key: 'wait', match: text })
        .then((r) => r.snapshot.matched);
      if (matched) {
        const result = await this.inspect(signal, {}, text);
        if (result.matched) return { ...result, evidence: 'observed' };
      }
      await delay(130, undefined, { signal });
    } while (Date.now() < deadline);
    throw Error('Wait timed out. Outcome unknown. Inspect before retrying any action.');
  }

  private async target(ref: string, action: string, signal?: AbortSignal) {
    const page = this.page;
    const element = this.references.get(ref);
    if (!page || !element) throw Error('The element ref is stale. Inspect again.');
    const before = await element.evaluate(checkTarget);
    const url = page.url();
    const critical =
      action === 'download' ||
      before.submit ||
      /delete|remove|erase|discard|send|submit|publish|pay|purchase|buy|checkout|transfer|confirm|authoriz|grant|reset|save|删除|清空|发送|提交|发布|付款|支付|购买|转账|确认|授权|重置|保存/i.test(
        before.label,
      );
    await this.bridge(
      'request_approval',
      {
        capability: 'browser',
        origin: new URL(url).origin,
        access: critical ? 'action' : 'write',
        summary: action + ' ' + before.label,
      },
      signal,
    );
    signal?.throwIfAborted();
    if (
      this.page !== page ||
      page.url() !== url ||
      this.references.get(ref) !== element ||
      JSON.stringify(before) !== JSON.stringify(await element.evaluate(checkTarget))
    )
      throw Error('Target changed during approval. Inspect again.');
    return { page, element, before };
  }

  async act(
    action: 'click' | 'fill' | 'scroll',
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const page = await this.ensure(signal);
    signal?.throwIfAborted();
    const abort = () => {
      void this.dispose();
    };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (action === 'scroll') {
        const distance = Number(args.pixels);
        if (!Number.isFinite(distance) || Math.abs(distance) > 1200)
          throw Error('Scroll distance must be within 1200 pixels');
        const origin = await this.authorizeRead(page, signal);
        await page.evaluate(
          ({ distance, origin }) => {
            if (location.origin !== origin) throw Error('Page changed');
            window.scrollBy({ top: distance, behavior: 'instant' });
          },
          { distance, origin },
        );
        return await this.inspect(signal);
      }
      const { element, before } = await this.target(String(args.ref), action, signal);
      const condition =
        args.waitFor === undefined ? undefined : waitCondition(args.waitFor, args.timeoutMs);
      if (condition) {
        const origin = await this.authorizeRead(page, signal);
        const state = await page.evaluate(scanPage, {
          origin,
          key: 'before',
          match: condition.text,
        });
        if (state.snapshot.matched) throw Error('Expected text already visible. Did not click.');
        if (JSON.stringify(before) !== JSON.stringify(await element.evaluate(checkTarget)))
          throw Error('Target changed. Inspect again.');
      }
      if (action === 'click') {
        const count = this.tabs.size;
        const popup =
          before.tag === 'A' &&
          (await element.evaluate((n) => (n as HTMLAnchorElement).target === '_blank'))
            ? page.waitForEvent('popup', { timeout: 1200 }).catch(() => null)
            : undefined;
        await element.click({ timeout: 10000 });
        if (popup && this.tabs.size === count) await popup;
      } else {
        if (typeof args.text !== 'string' || args.text.length > 4000)
          throw Error('Input must contain at most 4000 characters');
        if (before.tag === 'SELECT')
          await element.selectOption({ label: args.text }, { timeout: 3000 });
        else await element.fill(args.text, { timeout: 10000 });
      }
      this.invalidateReferences();
      if (condition) return await this.wait(condition.text, condition.timeout, signal);
      return {
        ...(await this.inspect(signal)),
        evidence: 'dispatched',
        warning: 'Action dispatched only. Verify the result before reporting success.',
      };
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async download(ref: string, signal?: AbortSignal) {
    const { element, page } = await this.target(ref, 'download', signal);
    const origin = new URL(page.url()).origin;
    let received: Download | undefined;
    const abort = () => {
      void this.dispose();
    };
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 20000);
    try {
      this.receive = (from, item) => {
        if (
          received ||
          from !== page ||
          !URL.canParse(item.url()) ||
          new URL(item.url()).origin !== origin
        )
          return false;
        received = item;
        return true;
      };
      const event = page.waitForEvent('download', { timeout: 10000 }).catch(() => undefined);
      await element.click({ timeout: 8000 });
      this.invalidateReferences();
      const file = await event;
      if (!file || file !== received)
        throw Error('No same-origin download received. Do not repeat the export automatically.');
      const stream = await file.createReadStream();
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const part of stream) {
        signal?.throwIfAborted();
        total += part.length;
        if (total > 8 * 1024 * 1024) throw Error('Download exceeds 8 MiB');
        chunks.push(part);
      }
      if (!total || (await file.failure())) throw Error('Incomplete download');
      return { name: file.suggestedFilename(), bytes: Buffer.concat(chunks) };
    } finally {
      this.receive = undefined;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (received) await (received as Download).delete().catch(() => {});
    }
  }

  async screenshot(signal?: AbortSignal): Promise<Uint8Array> {
    const page = await this.ensure(signal);
    signal?.throwIfAborted();
    return page.screenshot({ type: 'png', fullPage: false, timeout: 10_000 });
  }

  /** Observe the existing controlled page without opening another browser or navigating. */
  async preview(): Promise<{
    url: string;
    title: string;
    image: string;
    width: number;
    height: number;
  } | null> {
    const page = this.page;
    if (!page || page.isClosed()) return null;
    return {
      url: page.url(),
      title: await page.title(),
      image: Buffer.from(
        await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false, timeout: 5000 }),
      ).toString('base64'),
      ...page.viewportSize()!,
    };
  }

  async dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.invalidateReferences();
    this.tabs.clear();
    const server = this.server;
    this.server = undefined;
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
    if (server) {
      this.closing = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            server.close().catch(() => server.kill()),
            new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                void server
                  .kill()
                  .catch(() => {})
                  .then(resolve);
              }, 3000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
          this.closing = undefined;
        }
      })();
      return this.closing;
    }
  }
}
