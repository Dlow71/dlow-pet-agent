import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

test('workbench composition preserves drafts, tools, workspace selection and responsive navigation in both palettes', async () => {
  const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(
      resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'),
      [
        '--experimental-transform-types',
        '--disable-warning=ExperimentalWarning',
        resolve('tests/workbench-design-ui-check.ts'),
      ],
      { stdio: 'pipe', timeout: 45000 },
    );
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    child.stderr.on('data', (data) => (output += data));
    child.once('error', reject);
    child.once('close', (code) => done({ code, output }));
  });
  expect(result.code, result.output).toBe(0);
}, 55000);

test('sidebar resources and background opacity stay usable throughout conversations', async () => {
 const result = await new Promise<{code:number|null;output:string}>((done,reject) => {
   const child=spawn(resolve('apps/desktop/resources',process.platform==='win32'?'node.exe':'node'), ['--experimental-transform-types','--disable-warning=ExperimentalWarning',resolve('tests/sidebar-backdrop-ui-check.ts')], {stdio:'pipe',timeout:45000});
   let output='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);child.once('error',reject);child.once('close',code=>done({code,output}));
 });expect(result.code,result.output).toBe(0);
}, 55000);

test('window toolbar keeps native clearance and contextual controls aligned across layouts', async()=>{
 const result=await new Promise<{code:number|null;output:string}>((done,reject)=>{
 const child=spawn(resolve('apps/desktop/resources',process.platform==='win32'?'node.exe':'node'),['--experimental-transform-types','--disable-warning=ExperimentalWarning',resolve('tests/window-toolbar-ui-check.ts')],{stdio:'pipe',timeout:45000});
 let output='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);child.once('error',reject);child.once('close',code=>done({code,output}));
 });expect(result.code,result.output).toBe(0);
}, 55000);

test('reading position, permission keyboard controls, and MCP drafts survive updates', async () => {
  const child = Bun.spawn([
    resolve('apps/desktop/resources', process.platform === 'win32' ? 'node.exe' : 'node'),
    '--experimental-transform-types',
    '--disable-warning=ExperimentalWarning',
    resolve('tests/workbench-interactions.ts'),
    '--check',
  ], { stderr: 'pipe', timeout: 45000 });
  const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code, output).toBe(0);
}, 55000);
