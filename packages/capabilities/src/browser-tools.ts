import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { CapabilityContext } from './index';
import type { ManagedBrowser } from './browser';

const string = { type: 'string' };
const timeoutMs = { type: 'integer', minimum: 200, maximum: 20000 };
const offset = { type: 'integer', minimum: 0 };
const match = { type: 'string', minLength: 1, maxLength: 300 };
export function browserTools(context: CapabilityContext, browser: ManagedBrowser): AgentTool[] {
  const shared = context.browserMode === 'shared';
  function tool(
    name: string,
    label: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    run: (args: any, signal: AbortSignal | undefined, id: string) => Promise<unknown>,
  ): AgentTool {
    return {
      name: 'browser_' + name,
      label,
      description,
      executionMode: 'sequential',
      replay: 'never',
      parameters: { type: 'object', additionalProperties: false, properties, required },
      async execute(id, args, signal) {
        const result = context.browserMode
          ? await context.callHost(
              'browser_execute',
              {
                action: name,
                input: args,
                ...(name === 'download' ? { operationId: context.operationId(id) } : {}),
              },
              signal,
            )
          : await run(args, signal, id);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
      },
    };
  }
  return [
    tool(
      'inspect',
      'Read page',
      shared
        ? 'Read the exact tab shared for this turn. Never request login details. Use offsets for more.'
        : 'Read the selected assistant page and refresh refs. Controls in view come first. Use nextTextOffset and nextControlOffset for more. Tabs are opaque IDs.',
      { controlOffset: offset, textOffset: offset },
      [],
      (a, s) => browser.inspect(s, a),
    ),
    tool(
      'click',
      'Click on page',
      'Click a fresh ref once. Set waitFor to new receipt text to check the result. A click alone proves no outcome. Use browser_download instead for exports.',
      { ref: string, waitFor: match, timeoutMs },
      ['ref'],
      (a, s) => browser.act('click', a, s),
    ),
    tool(
      'wait',
      'Wait for page text',
      'Observe visible text without clicking again. Prefer a specific receipt. A timeout leaves the outcome unknown.',
      { text: match, timeoutMs },
      ['text'],
      (a, s) => browser.wait(a.text, a.timeoutMs, s),
    ),
    tool(
      'fill',
      'Fill or select',
      'Fill a non-sensitive field or select an option by exact label. Never enter credentials or codes.',
      { ref: string, text: { type: 'string', maxLength: 4000 } },
      ['ref', 'text'],
      (a, s) => browser.act('fill', a, s),
    ),
    tool(
      'scroll',
      'Scroll page',
      'Scroll by +/-1200 pixels at most, then read the new view.',
      { pixels: { type: 'number', minimum: -1200, maximum: 1200 } },
      ['pixels'],
      (a, s) => browser.act('scroll', a, s),
    ),
    tool(
      'download',
      'Save download',
      'Click once and save a same-origin document (up to 8 MiB) as a new artifact. Size and hash are verified. Use Office read_file with the asset ID to check its contents.',
      { ref: string },
      ['ref'],
      async (a, s, id) => {
        const operationId = context.operationId(id);
        const { name, bytes } = await browser.download(a.ref, s);
        return context.callHost(
          'browser_download',
          { operationId, name, dataBase64: bytes.toString('base64') },
          s,
        );
      },
    ),
    ...(shared
      ? []
      : [
          tool(
            'open',
            'Open page',
            'Open HTTP(S) in the isolated assistant browser. Set newTab to preserve the current page.',
            { url: string, newTab: { type: 'boolean' } },
            ['url'],
            (a, s) => browser.open(a.url, s, a.newTab),
          ),
          tool(
            'tab',
            'Select browser tab',
            'Select a returned tab ID, or close that tab and inspect the remaining selection.',
            { tabId: string, close: { type: 'boolean' } },
            ['tabId'],
            (a, s) => browser.tab(a.tabId, s, a.close),
          ),
          tool(
            'close',
            'Close assistant browser',
            'Close the isolated assistant browser and its tabs.',
            {},
            [],
            async () => {
              await browser.dispose();
              return { closed: true };
            },
          ),
        ]),
  ];
}
