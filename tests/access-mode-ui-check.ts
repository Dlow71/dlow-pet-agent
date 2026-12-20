import { openSettings, openConversationResource } from './helpers/navigation.ts';
/** Built UI against explicit host fixtures. Native persistence is checked separately. */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '../packages/capabilities/node_modules/playwright-core/index.mjs';
import { WorkbenchServer } from './helpers/ui-server.ts';

const now = Date.now();
const state: any = {
  settings: { provider:{baseUrl:'https://example.test/v1',model:'fixture',hasApiKey:false},language:'en',petSize:160,reducedMotion:true,activeSkin:'dlow.white-bear',capabilities:{local:false,browser:true,office:true,computer:false} },
  sessions:[{id:'access-session',title:'Access mode',createdAt:now,updatedAt:now,messages:[]}],activeSessionId:'access-session',workspaces:[],reminders:[],assets:[],approvals:[],skills:[],run:null,runtime:{state:'stopped'},
  account:{status:'signed_out',baseUrl:'https://example.test',display:{kind:'QUOTA',symbol:'',rate:1},subscriptions:[]},
};
let fail = false;
let hold: (() => void) | undefined;
let shouldHold = false;
const service = new WorkbenchServer(resolve('apps/desktop/dist'), async (method,args:any) => {
  if (method === 'get_snapshot') return state;
  if (method === 'get_transcript') return [];
  if (method === 'lease') return {};
  if (method === 'refresh_skills') return {skills:[]};
  if (method === 'set_access_mode') {
    if (shouldHold) await new Promise<void>(done => { hold=done; });
    if (fail) throw Error('Access setting could not be saved');
    assert(['default','full'].includes(args.mode));
    state.settings.accessMode=args.mode;
    service.broadcast('host-changed',{});
    return null;
  }
  throw Error(`Unexpected UI method: ${method}`);
});
const resources=resolve('apps/desktop/resources');
const metadata=JSON.parse(await readFile(join(resources,'browser-runtime.json'),'utf8'));
const browser=await chromium.launch({executablePath:join(resources,'browser-runtime',metadata.executable),headless:true});
try {
  const page=await browser.newPage({viewport:{width:1440,height:980}});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(await service.open());
  const trigger=page.locator('.composer-footer .access-mode-trigger');
  await trigger.waitFor();
  assert.match(await trigger.innerText(),/Default permissions/);
  await trigger.click();
  await page.waitForFunction(() => {
    const menu = document.querySelector('.access-mode-menu')?.getBoundingClientRect();
    const trigger = document.querySelector('.composer-footer .access-mode-trigger')?.getBoundingClientRect();
    return menu && trigger && Math.abs(menu.left - trigger.left) < 10;
  });
  const full=page.getByRole('menuitemradio',{name:/Full access/});
  fail=true;
  await full.click();
  await page.locator('.access-mode-error').waitFor();
  assert.notEqual(state.settings.accessMode,'full');
  assert.match(await trigger.innerText(),/Default permissions/);
  fail=false; shouldHold=true;
  await full.click();
  await page.waitForFunction(()=>document.querySelector('[role="menuitemradio"]')?.hasAttribute('disabled'));
  assert(await trigger.isDisabled());
  hold!(); shouldHold=false;
  await page.getByRole('button',{name:'Access mode: Full access',exact:true}).waitFor();
  assert.equal(state.settings.capabilities.local,false);
  await page.reload();
  await page.getByRole('button',{name:'Access mode: Full access',exact:true}).waitFor();
  await openSettings(page);
  await page.getByRole('button',{name:'Built-in tools',exact:true}).click();
  const local=page.getByRole('checkbox',{name:'Local files and commands',exact:true});
  assert(await local.isChecked()); assert(await local.isDisabled());
  await page.locator('.settings-workspace .access-mode-trigger').click();
  await page.getByRole('menuitemradio',{name:/Default permissions/}).click();
  await page.waitForFunction(()=>!document.querySelector('input[aria-label="Local files and commands"]')?.hasAttribute('disabled'));
  assert.equal(await local.isChecked(),false);
  await page.getByRole('button',{name:'Back to workbench',exact:true}).click();
  await trigger.click();
  await full.click();
  await page.getByRole('button',{name:'Access mode: Full access',exact:true}).waitFor();
  state.run={id:'busy',sessionId:state.activeSessionId,status:'running'};
  service.broadcast('host-changed',{});
  await page.waitForFunction(()=>document.querySelector('.composer-footer .access-mode-trigger')?.hasAttribute('disabled'));
  state.run=null; service.broadcast('host-changed',{});
  await page.waitForFunction(()=>!document.querySelector('.composer-footer .access-mode-trigger')?.hasAttribute('disabled'));
  await trigger.click();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('role') === 'menuitemradio');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'Access mode: Default permissions',exact:true}).waitFor();
  await trigger.click(); await page.keyboard.press('Escape');
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  await page.setViewportSize({width:440,height:900});
  await trigger.click();
  await page.getByRole('menu').waitFor();
  assert.equal(await page.locator('.access-mode-menu > button > svg:not(.access-mode-check)').count(), 0);
  assert.equal(await page.locator('.access-mode-check').count(), 1);
  await page.waitForFunction(()=>{
    const box=document.querySelector('.access-mode-menu')?.getBoundingClientRect();
    return box && box.x>=0 && box.right<=window.innerWidth+1;
  });
  const bounds=await page.getByRole('menu').boundingBox();
  assert(bounds && bounds.x>=0 && bounds.x+bounds.width<=441);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await mkdir(resolve('.local/screenshots'),{recursive:true});
  await page.screenshot({path:resolve('.local/screenshots/access-mode-mobile.png')});
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1440,height:980});
  await trigger.click();
  await page.getByRole('menu').waitFor();
  await full.click();
  await trigger.click();
  await page.getByRole('menuitemradio', { name: /Full access/ }).waitFor();
  await page.screenshot({path:resolve('.local/screenshots/access-mode-light.png')});
  await page.evaluate(()=>document.documentElement.classList.add('dark'));
  await page.screenshot({path:resolve('.local/screenshots/access-mode-dark.png')});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,failurePreservesMode:true,persistentAcrossReload:true,busyLocked:true,restoresLocalSetting:true,keyboard:true,mobile:true}));
} finally { await browser.close(); await service.close(); }
