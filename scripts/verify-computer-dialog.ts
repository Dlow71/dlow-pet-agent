import {readFileSync,writeFileSync} from 'node:fs';
const text = readFileSync('apps/desktop/electron/main.ts','utf8');
const method = text.slice(text.indexOf('  async confirmComputer('), text.indexOf('  async choose(kind)'));
if (!method.includes('dialog.showMessageBox(owner,')) throw Error('Expected production dialog implementation');
const code = `
const {app, BrowserWindow, dialog} = require('electron');
const windows = new Map();
let quitting = false;
const actions = {
${method}
};
function createWindow(name) {
   const w=windows.get(name);w.show();w.focus();return w;
}
// Standalone window. No Waven account, bridge, model or Computer Use service.
app.whenReady().then(async()=>{
  const w=new BrowserWindow({width:840,height:480,title:'Waven QA',show:false});
  windows.set('workbench',w);
  await w.loadURL('about:blank');
  for(const language of ['en','zh','en']){
    const ac=new AbortController();
    const i=globalThis.phase=(globalThis.phase||0)+1;
    const timer=setTimeout(()=>ac.abort(), i===3?1800:35000);
    const result=await actions.confirmComputer(language,ac.signal);
    clearTimeout(timer);
    if(result !== (i===2) || (i===3)!==ac.signal.aborted) throw Error('Unexpected decision for phase '+i);
    require('fs').appendFileSync('decisions.txt',i+': '+result+'\\n');
  }
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
`;
writeFileSync('test-ui/check.cjs',new Bun.Transpiler({loader:'ts',target:'node'}).transformSync(code));
