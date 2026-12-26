const fs=require('fs'), path=require('path'), http=require('http'), crypto=require('crypto'), assert=require('assert/strict')
const {spawn,execFileSync}=require('child_process'), {chromium}=require('playwright-core')
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(fn){for(let i=0;i<100;i++){const val=await fn();if(val)return val;await delay(800)}throw Error('timeout '+String(fn).slice(0,100))}
const file='Waven-0.6.1-win-x64.exe', payload=fs.readFileSync('staged/'+file)
const hash=crypto.createHash('sha512').update(payload).digest('base64')
const marker=crypto.randomUUID(),data=path.join(process.env.RUNNER_TEMP,'waven-profile')
const exe=process.env.WAVEN_TEST_EXE=path.join(process.env.LOCALAPPDATA,'Programs','Waven','Waven.exe')
let base,page,continued=false
const server=http.createServer(async(req,res)=>{
 const url=req.url.split('?')[0]
 console.log(req.method,url)
 if(url.endsWith('.yml'))return res.end(`version: 0.6.1
files:
  - url: ${base+file}
    sha512: ${hash}
    size: ${payload.length}
path: ${base+file}
sha512: ${hash}
`)
 if(url==='/'+file){res.setHeader('Content-Length',payload.length);return res.end(payload)}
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
 const child=spawn(exe,['--remote-debugging-port=9428'],{env:{...process.env,DLOW_PET_DATA_DIR:data,DLOW_UPDATE_FEED_URL:base},stdio:'ignore'})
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
 const child=await launch()
 const {settings,activeSessionId:sessionId,appVersion}=await snapshot()
 assert.equal(appVersion,'0.6.0')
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
 const check=await invoke('check_update');console.log(check.phase,check.version,check.error);assert.equal(check.version,'0.6.1')
 const ready=await invoke('download_update');console.log(ready.phase,ready.error);assert.equal(ready.phase,'ready')
 const wizard=spawn('pwsh.exe',['-NoProfile','-File','probe/next.ps1'],{stdio:'inherit',env:{...process.env,WAVEN_VERIFY_SHA:crypto.createHash('sha256').update(payload).digest('hex')}})
 await invoke('install_update').catch(()=>{})
 await new Promise(resolve=>{if(wizard.exitCode!==null)resolve();else wizard.once("exit",resolve)}); assert.equal(wizard.exitCode,0); console.log("wizard finished",child.exitCode)
 await until(()=>ps('(Get-Item $env:WAVEN_TEST_EXE -ErrorAction SilentlyContinue).VersionInfo.FileVersion; exit 0').startsWith('0.6.1'))
 await delay(22000)
 wizard.kill()
 ps('Get-Process Waven -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:WAVEN_TEST_EXE} | Stop-Process -Force; exit 0')
 await delay(2500)
 await launch()
 const after=await snapshot()
 assert.equal(after.appVersion,'0.6.1');assert.equal(after.settings.provider.model,'fixture-model')
 assert(after.reminders.some(r=>r.id===reminder.id))
 assert(fs.readdirSync(data).some(n=>n.startsWith('before-update-')))
 assert(old===await transcript())
 console.log('identical transcript, reminder, settings and database backup verified')
 await send('continue','continued-reply')
 assert(continued)
 console.log('continued conversation with both earlier messages in provider request')
}
test().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})
