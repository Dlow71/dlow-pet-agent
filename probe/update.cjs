const fs=require('fs'), path=require('path'), http=require('http'), crypto=require('crypto'), assert=require('assert/strict')
const {spawn,execFileSync}=require('child_process'), {chromium}=require('playwright-core')
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(fn){for(let i=0;i<100;i++){const val=await fn();if(val)return val;await delay(800)}throw Error('timeout '+String(fn).slice(0,100))}
assert.equal(process.env.DISPOSABLE_RUNNER,'github-hosted')
assert.equal(process.platform,'win32')
let file,payload,hash,version
const marker=crypto.randomUUID(),data=path.join(process.env.APPDATA,'com.dlow.pet-agent')
const exe=process.env.WAVEN_TEST_EXE=path.join(process.env.LOCALAPPDATA,'Programs','Custom install','Waven','Waven.exe')
let base,page,continued=false
const server=http.createServer(async(req,res)=>{
 const url=req.url.split('?')[0]
 console.log(req.method,url)
 if(url==='/electron.yml' && version)return res.end(`version: ${version}
files:
  - url: ${base+file}
    sha512: ${hash}
    size: ${payload.length}
path: ${base+file}
sha512: ${hash}
`)
 if(file&&url==='/'+file){res.setHeader('Content-Length',payload.length);return res.end(payload)}
 if(url.endsWith('/chat/completions')){
 let body='';for await(const chunk of req)body+=chunk
 continued=body.includes(marker)&&body.includes('previous-reply')
 res.setHeader('Content-Type','text/event-stream')
 for(const stop of [false,true])res.write('data: '+JSON.stringify({choices:[{index:0,delta:stop?{}:{role:'assistant',content:continued?'continued-reply':'previous-reply'},finish_reason:stop?'stop':null}]})+'\n\n')
 return res.end('data: [DONE]\n\n')
 }
 res.writeHead(404);res.end()
})
const invoke=(name,args={})=>page.evaluate(({name,args})=>window.dlowDesktop.invoke(name,args),{name,args})
const snapshot=()=>invoke('get_snapshot')
async function launch(){
 const child=spawn(exe,['--remote-debugging-port=9428'],{env:{...process.env,DLOW_UPDATE_FEED_URL:base},stdio:['ignore','ignore','pipe']})
 child.stderr.on('data',chunk=>{for(const line of chunk.toString().split('\n'))if(/FATAL|Check failed|Assertion failed/.test(line))console.log(line.slice(0,200))})
 child.once('exit',code=>console.log('app exit',code))
 const endpoint='http://127.0.0.1:9428'
 await until(()=>fetch(endpoint+'/json/version').then(r=>r.ok).catch(()=>false))
 const browser=await chromium.connectOverCDP(endpoint)
 page=await until(()=>browser.contexts()[0].pages().find(p=>p.url().startsWith('dlow://app/')))
 await page.waitForFunction(()=>window.dlowDesktop&&!!document.querySelector('button'))
 console.log('launched',(await snapshot()).appVersion)
 return child
}
const ps=cmd=>execFileSync('pwsh.exe',['-NoProfile','-Command',cmd],{encoding:'utf8'}).trim()
async function test(){
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port+'/'
 let child=await launch()
 const {settings,activeSessionId:sessionId,appVersion}=await snapshot()
 assert.equal(appVersion,'0.6.1')
 settings.language='en'
 Object.assign(settings.provider,{model:'fixture-model',baseUrl:base+'v1',keyStorage:'local'})
 await invoke('save_settings',{settings,apiKey:crypto.randomUUID()})
 const reminder=await invoke('create_reminder',{title:'upgrade-test',dueAt:Date.now()+3600000,operationId:crypto.randomUUID()})
 const transcript=async()=>JSON.stringify(await invoke('get_transcript',{sessionId}))
 async function send(message,expected){
 await invoke('send_message',{sessionId,requestId:crypto.randomUUID(),message})
 await until(async()=>{const {run}=await snapshot();if(run?.status==='failed')throw Error(run.error);return run?.status==='completed'&&(await transcript()).includes(expected)})
 }
 await send(marker,'previous-reply')
 const old=await transcript()
 assert(old.includes(marker))
 console.log('saved chat')
 for(const target of ['0.6.2','0.6.3']){
 version=target
 file='Waven-'+target+'-win-x64.exe'
 payload=fs.readFileSync((target==='0.6.2'?'staged/':'apps/desktop/release/')+file)
 hash=crypto.createHash('sha512').update(payload).digest('base64')
 const hash256=crypto.createHash('sha256').update(payload).digest('hex')
 console.log('Upgrading to',target,hash256)
 const check=await invoke('check_update');console.log(check.phase,check.version,check.error);assert.equal(check.version,target)
 await page.locator('.update-pill').click()
 const dialog=page.locator('.update-popover')
 await dialog.getByRole('button',{name:/Download update|下载更新/}).click()
 await page.locator('.update-pill[data-update-phase="ready"]').waitFor({timeout:60000})
 const observer=spawn('pwsh.exe',['-NoProfile','-File','probe/observe.ps1'],{stdio:'inherit',env:{...process.env,WAVEN_VERIFY_SHA:hash256,WAVEN_TARGET:target}})
 const finished=new Promise(resolve=>observer.once('exit',resolve))
 await dialog.getByRole('button',{name:/Restart and update|重启并更新/}).click().catch(e=>{if(!page.isClosed())throw e})
 assert.equal(await finished,0)
 assert.notEqual(child.exitCode,null)
 await delay(5500)
 // New process launched by NSIS has no debugging port. Reopen it with CDP after verifying its window.
 ps('Get-Process Waven -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:WAVEN_TEST_EXE} | Stop-Process -Force; exit 0')
 await delay(2500)
 child=await launch()
 const after=await snapshot()
 assert.equal(after.appVersion,target);assert.equal(after.settings.provider.model,'fixture-model')
 assert(after.reminders.some(r=>r.id===reminder.id))
 assert.equal(fs.readdirSync(data).filter(n=>n.startsWith('before-update-')).length,target==='0.6.2'?1:2)
 assert(old===await transcript())
 console.log('identical transcript, reminder, settings and database backup verified')
 }
 await send('continue','continued-reply')
 assert(continued)
 console.log('continued conversation with both earlier messages in provider request')
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})
