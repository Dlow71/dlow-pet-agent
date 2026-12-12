import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { ManagedBrowser } from './browser.ts';
import { exerciseBrowser } from './browser-scenario.ts';
await exerciseBrowser(
  (base) =>
    new ManagedBrowser(
      async (name, args) => {
        if (name === 'request_approval') assert.equal(args.origin, base);
        return { allowed: true };
      },
      { headless: true, resourceDir: resolve('apps/desktop/resources') },
    ),
);
console.log('Browser flow passed');
