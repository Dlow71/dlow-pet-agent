import { app, BrowserWindow } from 'electron';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { AgentBrowser } from '../apps/desktop/electron/agent-browser';
import { EmbeddedBrowser } from '../apps/desktop/electron/browser';
import { exerciseBrowser } from '../packages/capabilities/src/browser-scenario';

import { writeFileSync } from 'node:fs';
const mark = (s: string) => writeFileSync(process.env.WAVEN_TEST_REPORT!, s);
app.on('window-all-closed', () => {});
mark('startup');
void app.whenReady().then(async () => {
  try {
    await exerciseBrowser((base) => {
      const b = new AgentBrowser(true, () => {});
      assert.equal(b.begin('demo', 'job'), 'embedded');
      const run = (action: string, a: Record<string, unknown> = {}) =>
        b.execute('job', action, a, async (origin) => assert.equal(origin, base));
      return {
        open: (url) => run('open', { url }),
        act: (action, args) => run(action, args),
        tab: (tabId, _, close) => run('tab', { tabId, close }),
        inspect: (_, args) => run('inspect', args),
        download: (ref) => run('download', { ref }),
        wait: (text, timeoutMs) => run('wait', { text, timeoutMs }),
        dispose: async () => {
          b.end('job');
          b.sync(undefined);
        },
      };
    });
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        req.url === '/private'
          ? 'other-tab-private'
          : '<button>Share fixture</button><input hidden type=password value="not-exported">',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + (server.address() as any).port;
    const window = new BrowserWindow({ show: false });
    const b = new AgentBrowser(false, () => {});
    const ui = new EmbeddedBrowser(
      () => window,
      () => {},
      b,
    );
    ui.layout({ x: 0, y: 0, width: 300, height: 260 }, true);
    const run = (action: string, a: any = {}, approve = async () => {}) =>
      b.execute('job', action, a, approve);
    try {
      for (const path of ['/private', '/shared']) {
        await ui.open(new URL(base + path), '', false);
        const wc = (window.contentView.children.at(-1) as Electron.WebContentsView).webContents;
        if (wc.isLoading()) await once(wc, 'did-stop-loading');
      }
      const tab = ui.state().active!;
      assert.equal(b.begin('demo', 'job'), undefined);
      await assert.rejects(run('inspect'), /ended/);
      await ui.action('share', tab, 'demo');
      assert.equal(b.begin('demo', 'job'), 'shared');
      const p = await run('inspect');
      assert.match(p.text, /Share fixture/);
      assert.doesNotMatch(JSON.stringify(p), /other-tab-private|not-exported|tabId/);
      await assert.rejects(run('tab', { tabId: ui.state().tabs[0].id }), /Only the shared/);
      await assert.rejects(
        run('click', { ref: p.controls[0].ref }, async () => {
          b.revoke();
        }),
        /ended/,
      );
      await assert.rejects(run('inspect'), /ended/);
      b.end('job');
      await ui.action('share', tab, 'demo');
      assert.equal(b.begin('demo', 'job'), 'shared');
      await assert.rejects(run('click', { ref: p.controls[0].ref }), /Inspect again/);
      await run('inspect');
      b.end('job');
      assert.equal(ui.state().shared, null);
      assert.equal(b.begin('demo', 'next'), undefined);
      await ui.action('share', tab, 'demo');
      const sharedPage = (window.contentView.children.at(-1) as Electron.WebContentsView)
        .webContents;
      await sharedPage.executeJavaScript('document.querySelector("input").hidden=false');
      assert.equal(b.begin('demo', 'job'), 'shared');
      await assert.rejects(run('inspect'), /Sign in manually/);
      assert.equal(ui.state().shared, null);
      b.end('job');
      await ui.action('share', tab, 'demo');
      b.sync('another');
      assert.equal(ui.state().shared, null);
    } finally {
      ui.close();
      window.destroy();
      server.closeAllConnections();
      server.close();
    }
    mark('PASS Electron long page, iframe, tabs, receipt, download and isolated one-turn sharing');
    app.exit(0);
  } catch (e) {
    mark(String((e as Error)?.stack ?? e));
    console.error(e);
    app.exit(1);
  }
});
