import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { ManagedBrowser } from './browser.ts';
type ScenarioBrowser = Pick<
  ManagedBrowser,
  'open' | 'act' | 'tab' | 'inspect' | 'download' | 'wait' | 'dispose'
>;
export async function exerciseBrowser(create: (base: string) => ScenarioBrowser) {
  let exportsStarted = 0;
  let saves = 0;
  const server = createServer((req, res) => {
    if (req.url === '/report') {
      exportsStarted++;
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="report.csv"',
      });
      return res.end('row,total\n72,98765\n');
    }
    if (req.url === '/save') {
      saves++;
      return res.end('ok');
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/compare') return res.end('<title>Comparison</title>Selected row 71');
    if (req.url === '/details') return res.end('<title>Details</title>Selected row 72');
    if (req.url === '/long')
      return res.end(
        '<style>body{margin:0}div{height:40px;overflow:hidden}button{display:block}</style>' +
          Array.from(
            { length: 72 },
            (_, i) =>
              '<div><button>record ' + (i + 1) + '</button>' + 'sample data '.repeat(15) + '</div>',
          ).join('') +
          '<p>total: 98765</p>',
      );
    res.end(`<title>Fixture</title><iframe srcdoc="<label for=area>District</label><select id=area><option>East</option><option>West</option></select><button onclick='this.textContent=document.querySelector(&quot;select&quot;).value'>Show district</button>"></iframe>
 <input type=password value="secret-pass"><input autocomplete="one-time-code" value="secret-code">
 <iframe sandbox srcdoc="<button>private-sandbox</button>"></iframe>
 <a target="_blank" href="/details">Details</a><a target="_blank" href="/compare">Compare</a>
 <button onclick="fetch('/save').then(()=>setTimeout(()=>document.querySelector('p').innerText='Saved #72',400))">Save</button>
 <a href="/report" download>Export</a><p>Waiting</p>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as any).port;
  const browser = create(base);
  try {
    let p: any = await browser.open(base + '/long');
    const ref = (label: string) => p.controls.find((c: any) => c.label === label)?.ref;
    assert.equal(p.nextControlOffset, 70);
    assert.equal(p.nextTextOffset, 12000);
    p = await browser.inspect(undefined, {
      controlOffset: p.nextControlOffset,
      textOffset: p.nextTextOffset,
    });
    assert.ok(ref('record 72'));
    assert.match(p.text, /total: 98765/);
    assert.equal(p.nextControlOffset, null);
    for (let i = 0; i < 3; i++) p = await browser.act('scroll', { pixels: 980 });
    assert.ok(ref('record 72'), 'button 72 at the viewport bottom must be exposed');
    assert.match(p.text, /total: 98765/);
    p = await browser.open(base + '/?token=secret-url');
    assert.doesNotMatch(JSON.stringify(p), /secret-(pass|code|url)/);
    assert.equal(p.omittedFrames, 1);
    assert.ok(!ref('private-sandbox'));
    assert.ok(ref('District'));
    p = await browser.act('fill', { ref: ref('District'), text: 'West' });
    p = await browser.act('click', { ref: ref('Show district') });
    assert.ok(ref('West'));
    assert.equal(p.evidence, 'dispatched');
    assert.equal(saves, 0);
    const original = p.tabId;
    p = await browser.act('click', { ref: ref('Details') });
    assert.equal(p.tabs.length, 2);
    const details = p.tabs.find((t: any) => t.id !== original).id;
    p = await browser.act('click', { ref: ref('Compare') });
    assert.equal(p.tabs.length, 3);
    const compare = p.tabs.find((t: any) => t.id !== original && t.id !== details).id;
    p = await browser.tab(compare);
    assert.match(p.text, /Selected row 71/);
    p = await browser.tab(details);
    assert.match(p.text, /Selected row 72/);
    p = await browser.tab(compare, undefined, true);
    assert.equal(p.tabs.length, 2);
    p = await browser.tab(original);
    assert.ok(ref('West'));
    p = await browser.act('click', { ref: ref('Save'), waitFor: 'Saved #72' });
    assert.equal(p.evidence, 'observed');
    assert.equal(saves, 1);
    await assert.rejects(browser.wait('never appears', 300), /timed out/);
    p = await browser.inspect();
    await assert.rejects(
      browser.act('click', { ref: ref('Save'), waitFor: 'Saved #72' }),
      /already/,
    );
    assert.equal(saves, 1);
    p = await browser.inspect();
    const file = await browser.download(ref('Export'));
    assert.equal(file.name, 'report.csv');
    assert.equal(file.bytes.toString(), 'row,total\n72,98765\n');
    assert.equal(exportsStarted, 1);
  } finally {
    await browser.dispose();
    server.closeAllConnections();
    server.close();
  }
}
