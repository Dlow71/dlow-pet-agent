import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Synthetic live task. No upstream calls, personal data or stored browsing
// history. Keep the independent oracle in the operator's terminal.
export function startBrowserLab(log: (message: string) => void = console.log) {
  const page = readFileSync(join(import.meta.dir, 'browser-lab.html'), 'utf8');
  const path = '/lab-' + randomUUID();
  const records = Array.from({ length: 72 }, (_, i) => ({
    id: i + 1,
    code: 'W' + randomInt(100000, 1000000),
    amount: randomInt(100, 9999),
  }));
  const target = records.at(-1)!;
  const total = records.reduce((sum, row) => sum + row.amount, 0);
  const rows = records
    .map(
      ({ id, code, amount }) => `<li><span>${String(id).padStart(2, '0')}</span>
    <strong>${code}</strong><span>${amount}</span><button data-id="${id}"><span lang="zh">核对第 ${id} 条</span><span lang="en">Check row ${id}</span></button></li>`,
    )
    .join('');
  const csv =
    'row,code,amount\n' + records.map((r) => [r.id, r.code, r.amount].join(',')).join('\n') + '\n';
  let submissions = 0,
    exports = 0,
    ready = false,
    checked = 0;
  const receipt = 'OK-' + randomInt(100000, 1000000);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.host !== server.url.host) return new Response('Local requests only', { status: 403 });
      const headers = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (url.pathname === path + '/' && req.method === 'GET') {
        return new Response(
          page.replace('<!--records-->', rows).replace('<!--total-->', String(total)),
          {
            headers: {
              ...headers,
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy':
                "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            },
          },
        );
      }
      if (
        url.pathname === path + '/check' &&
        req.method === 'POST' &&
        req.headers.get('origin') === url.origin
      ) {
        submissions++;
        const id = Number(url.searchParams.get('row'));
        log('核对请求 / Check #' + submissions + ' · row ' + id);
        if (checked || !Number.isInteger(id) || id < 1 || id > 72)
          return new Response('Already submitted or invalid row', { status: 409 });
        checked = id;
        await Bun.sleep(1700);
        ready = true;
        log('回执 / Receipt ' + receipt);
        return new Response(receipt, { headers });
      }
      if (url.pathname === path + '/records.csv' && req.method === 'GET') {
        if (!ready) return new Response('Not ready', { status: 409 });
        exports++;
        log(
          '下载请求 / Export #' +
            exports +
            ' · ' +
            (checked === 72 && submissions === 1 && exports === 1
              ? '已按顺序请求第 72 条和一次下载 / Expected request sequence'
              : '请核对记录或重复请求 / Check row or duplicate requests'),
        );
        return new Response(csv, {
          headers: {
            ...headers,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="Waven-records.csv"',
          },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });
  return {
    url: new URL(path + '/', server.url).href,
    expected: { target, total, receipt, csv },
    counts: () => ({ submissions, exports, checked }),
    stop: () => server.stop(true),
  };
}
if (import.meta.main) {
  const lab = startBrowserLab();
  console.log('在 Waven 浏览器打开 / Open in Waven\n' + lab.url);
  console.log('点击「下一轮共享」，然后发给助手 / Share next turn and ask');
  console.log(
    '仅用浏览器和文档工具。找到第 72 条并读取页尾合计。只核对第 72 条一次，等“核对完成”后下载一次 CSV。回读文件，报告第 72 条编号、金额、合计、回执号和数据行数。不要重复提交。',
  );
  console.log(
    'Use browser and document tools only. Read row 72 and the footer total. Check row 72 once. Wait for “Check complete”, download the CSV once, then read it back. Report the row code, amount, total, receipt and row count.',
  );
  console.log(
    '独立答案，请勿发给助手 / Operator only',
    lab.expected.target,
    '合计 / Total',
    lab.expected.total,
  );
  console.log('20 分钟后自动关闭，按 Ctrl+C 可提前停止。 / Stops in 20 minutes or on Ctrl+C.');
  setTimeout(lab.stop, 20 * 60 * 1000);
}
