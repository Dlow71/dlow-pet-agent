import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('access mode UI preserves permissions on failure, persists selection and supports keyboard and narrow windows', async () => {
  const result = await new Promise<{code:number|null;output:string}>((done,reject) => {
    const child=spawn(resolve('apps/desktop/src-tauri/resources',process.platform==='win32'?'node.exe':'node'),
      ['--experimental-transform-types','--disable-warning=ExperimentalWarning',resolve('tests/access-mode-ui-check.ts')],{stdio:'pipe',timeout:70000});
    let output='';
    child.stdout.on('data',chunk=>{output+=chunk;});
    child.stderr.on('data',chunk=>{output+=chunk;});
    child.once('error',reject);
    child.once('close',code=>done({code,output}));
  });
  expect(result.code,result.output).toBe(0);
  expect(result.output).toContain('"passed":true');
},80000);
