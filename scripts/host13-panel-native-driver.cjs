const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url'),{createHash}=require('node:crypto'),{EventEmitter}=require('node:events');
const e=require('electron'), app=e.app, root=path.resolve(process.env.QA_FIXTURE_ROOT||'.'), host=path.join(root,'host'), ext=process.env.QA_EXT||path.join(root,'ext'), suffix=process.env.QA_RUN||'baseline', out=path.join(root,'evidence',suffix), profile=path.join(root,'profiles',suffix);
if(!fs.existsSync(path.join(root,'.camera-fx-disposable-qa'))||!/^candidate-panel-[a-zA-Z0-9_-]+$/.test(suffix)||!process.env.QA_SHA||!process.env.QA_ZIP)throw Error('Marked disposable host root and named candidate ZIP/run required');
const hostPin=require('node:child_process').execFileSync('git',['-C',host,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();if(hostPin!=='61562cbeb69640b7985d8a0c31aaee9a7cc4c843')throw Error('Host fixture does not match the reviewed release');
const cold=process.env.QA_REOPEN==='yes';if(cold?!fs.existsSync(path.join(profile,'fixture-reopen.json')):fs.existsSync(profile))throw Error('Unexpected disposable profile state');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(out,{recursive:true});
if(!cold)fs.writeFileSync(path.join(profile,'library.json'),JSON.stringify({version:1,sounds:Array.from({length:28},(_,i)=>({id:'fixture-'+String(i+1).padStart(2,'0'),name:'QA sound '+String(i+1).padStart(2,'0'),file:'',volume:0,order:i,createdAt:i+1})),settings:{openAtLogin:false},scenes:[],tags:[]}));
const temp=path.join(profile,'temp');fs.mkdirSync(temp,{recursive:true});process.env.SIDETONE_USER_DATA=profile;process.env.SIDETONE_EXTENSIONS_TEST='1';process.env.TMP=process.env.TEMP=temp;
app.setPath('temp',temp);app.setPath('userData',profile);app.setAppPath(host);app.setName('Sidetone isolated QA');app.setVersion('1.3.0');
app.commandLine.appendSwitch('mute-audio');app.commandLine.appendSwitch('disable-renderer-backgrounding');app.commandLine.appendSwitch('disable-background-timer-throttling');app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');app.commandLine.appendSwitch('use-fake-device-for-media-stream');
let win,obs,socket;const cues=[],starts=[],ev={steps:[],errors:[],stage:'start',boundaries:{hiddenWindow:true,mockOBS:true,noHardware:true,noShortcuts:true,mute:true,profile:'disposable',taggedManagerAndRenderer:true}};const id='sidetone-camera-fx';
const log=(k,v)=>{ev.steps.push({k,v});console.log('QA',k,JSON.stringify(v))},wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(task,msg,max=10000){let err;for(let t=0;t<max;t+=100){try{let v=await task();if(v)return v}catch(e){err=e.message}await wait(100)}throw Error('Timeout '+msg+' '+(err||''))}
function check(k,v){if(!v)throw Error(k);log(k,true)}
const BW=e.BrowserWindow;
class QAWindow extends BW{constructor(o){super({...o,show:false,skipTaskbar:true,focusable:false,webPreferences:{...o.webPreferences,backgroundThrottling:false,paintWhenInitiallyHidden:true}});win=this;this.webContents.on('did-fail-load',(_,code,desc,url)=>ev.errors.push({code,desc,url:url.split('?')[0]}));}show(){}focus(){}}
class SilentTray extends EventEmitter{setContextMenu(){} setToolTip(){} destroy(){}}
const Module=require('node:module'),old=Module._load,quietKeys={register(){return true},isRegistered(){return false},unregister(){},unregisterAll(){}};
const safeE=new Proxy(e,{get(t,k){if(k==='BrowserWindow')return QAWindow;if(k==='Tray')return SilentTray;if(k==='globalShortcut')return quietKeys;return Reflect.get(t,k)}});
Module._load=function(x,p,i){if(x==='electron')return safeE;if(x==='node-hid')return {devices:()=>[]};return old.call(this,x,p,i)};
const main=code=>win.webContents.executeJavaScript(code);const frame=()=>win.webContents.mainFrame.framesInSubtree.find(f=>f.url==='sidetone-panel://'+id+'/panel.html');const panel=code=>frame().executeJavaScript(code);
const click=(s)=>main('document.querySelector('+JSON.stringify(s)+').click();true');const exists=(s)=>main('!!document.querySelector('+JSON.stringify(s)+')');const vis=(s)=>main('!!document.querySelector('+JSON.stringify(s)+')?.getClientRects().length');
const E='[data-extension-action=', nav='[data-extension-panel-id="sidetone-camera-fx"]',page='[data-extension-panel-view="sidetone-camera-fx"]';
async function persist(){fs.writeFileSync(path.join(out,cold?'cold-result.json':'result.json'),JSON.stringify(ev,null,2))}
async function run(){
 const index=JSON.parse(fs.readFileSync(path.join(ext,'index.json')));const fixture=path.join(host,'tests','fixtures','extensions');const zip=process.env.QA_ZIP||path.join(ext,'release',index.extensions[0].asset);const buf=fs.readFileSync(zip);const sha=createHash('sha256').update(buf).digest('hex');if(sha!==(process.env.QA_SHA||'31d19465e073e3d3b9b610c242760f7b6393b8ab59f40c2ffc20827023ed520b'))throw Error('ZIP hash mismatch');
 const dest=path.join(fixture,index.extensions[0].asset);fs.mkdirSync(fixture,{recursive:true});fs.writeFileSync(dest,buf);index.extensions[0].sha256=sha;fs.writeFileSync(path.join(fixture,'test-index.json'),JSON.stringify(index));ev.packageSHA=sha;
 const mock=await import(pathToFileURL(path.join(ext,'scripts','mock-obs.mjs')).href);obs=await mock.startMockObs({port:0,scenes:['Main']});if(!obs.port)throw Error('mock port failed');
 // App ready handlers and schemes must register synchronously before ready; main loaded before async startup below.
 await until(()=>win&&!win.isDestroyed(),'window');await until(()=>exists('#navExtensions'),'menu');
 await until(()=>{try{return fs.readFileSync(path.join(profile,'sidetone.log'),'utf8').includes('[renderer] ready:')}catch{return false}},'host UI initialization');await wait(250);check('no-visible-window',!win.isVisible()); if(await vis('#whatsNewDialog[open]')) await click('#btnWhatsNewDone'); await until(async()=>!await vis('#whatsNewDialog[open]'),'release notes dismissed');
 await click('#navExtensions');await until(()=>vis(E+'"install"]'),'install card');await click(E+'"install"]');await until(()=>exists(nav),'installed sidebar');
 await click(nav);await until(()=>vis(page+' .extensionPanelOff'),'disabled panel placeholder');
 log('off-label',await main('document.querySelector(".extensionPanelOffMessage").innerText'));
 check('before-enable-no-live-iframe',!await vis(page+' iframe'));
 await click(page+' [data-extension-action="open-extensions"]');await until(()=>vis(E+'"details"]'),'details');await click(E+'"details"]');
 await until(()=>vis('dialog [data-setting-key="obsUrl"]'),'settings form');await main('(()=>{const e=document.querySelector(\'dialog [data-setting-key="obsUrl"]\');e.value='+JSON.stringify('ws://127.0.0.1:'+obs.port)+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');await click('dialog [data-extension-action="save-settings"]');
 await until(async()=>{try{let j=JSON.parse(fs.readFileSync(path.join(profile,'extensions.json')));return JSON.stringify(j).includes('ws://127.0.0.1:'+obs.port)}catch{return false}},'mock settings saved');
 await click('dialog .extensionDialogClose');await click(E+'"toggle"]');await until(async()=>{let x=await main('window.api.getExtensionDetails("sidetone-camera-fx")');return x?.extension?.status==='ready'},'real manager ready',20000);
 await click(nav);await until(()=>frame(),'sandboxed Camera FX frame');await until(()=>panel('document.getElementById("status-pill-text")?.textContent?.toLowerCase()==="ready"'),'ready in actual panel');
 const src=await main('document.querySelector(".extensionPanelPageFrame").getAttribute("src")');log('ready-frame',src);check('frame-sandbox',await main('document.querySelector(".extensionPanelPageFrame").getAttribute("sandbox")==="allow-scripts"'));
 const shot=async n=>fs.writeFileSync(path.join(out,n+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true})).toPNG());
 await shot('01-active-sidebar');
 const entry=obs.getState().inputs.find(x=>x.inputKind==='browser_source');if(!entry)throw Error('mock did not receive browser source');const url=new URL(entry.inputSettings.url);const wsURL='ws://'+url.host+'/ws?role=overlay&token='+encodeURIComponent(url.searchParams.get('token'));const WS=require(path.join(ext,'node_modules','ws'));socket=new WS(wsURL);socket.on('error',()=>{});socket.on('open',()=>socket.send(JSON.stringify({type:'hello',role:'overlay'})));socket.on('message',raw=>{const m=JSON.parse(raw);if(m.type==='cue'){cues.push({actionId:m.actionId});socket.send(JSON.stringify({type:'prepared',id:m.id}));}if(m.type==='start'){starts.push(true);socket.send(JSON.stringify({type:'started',id:m.id}));setTimeout(()=>{if(socket.readyState===1)socket.send(JSON.stringify({type:'done',id:m.id}))},45)}});
 await until(()=>socket.readyState===1,'overlay mock');await wait(250);
 await panel('document.querySelector(\'.tab[data-tab="presets"]\').click(); true');await wait(120);
 await panel('(()=>{for(const [id,v] of [["preset-name","QA green"],["preset-text","Fixture marker"],["preset-subtext","Isolated view"],["preset-style","green"]]){const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event("input",{bubbles:true}));if(id==="preset-style")e.dispatchEvent(new Event("change",{bubbles:true}));}return true})()');
 const frameId=frame().routingId, draft=await panel('document.getElementById("preset-text").value');await click('#navSounds');await until(()=>vis('#navSounds.active'),'Sounds');await click(nav);await until(()=>vis(page+' iframe'),'reopen');
 check('unsaved-draft-retained',frame().routingId===frameId&&(await panel('document.getElementById("preset-text").value'))===draft);
 await click('#navExtensions');await until(()=>vis(E+'"details"]'),'details again');await click(E+'"details"]');await until(()=>vis('dialog [data-extension-action="open-panel"]'),'route button');check('no-duplicate-details-iframe',!await exists('dialog iframe'));
 await click('dialog [data-extension-action="open-panel"]');await until(()=>vis(page+' iframe'),'same active pane');check('details-same-frame-and-draft',frame().routingId===frameId&&(await panel('document.getElementById("preset-text").value'))==='Fixture marker');
 await panel('document.getElementById("btn-preset-save").click();true');const notice=await until(async()=>{let t=await panel('document.getElementById("notice")?.innerText');return t?.includes('saved')&&t},'save notice');log('save-notice',notice);
 await panel('document.getElementById("btn-preset-test").click();true');await until(()=>cues.some(q=>q.actionId==='custom')&&starts.length,'non-flashing custom cue');let action=await until(async()=>{let t=await panel('document.getElementById("notice")?.innerText');return t?.toLowerCase().includes('started')&&t},'test notice');log('test-notice',action);
 await wait(1000);let t2=await panel('document.getElementById("notice")?.innerText');check('action-notice-retained-at-1s',t2===action);
 await shot('02-actual-draft-result');log('cues',{count:cues.length,starts:starts.length,onlyCustom:cues.every(v=>v.actionId==='custom')});
 if(process.env.QA_EXTRA_SCRIPT)await require(path.resolve(process.env.QA_EXTRA_SCRIPT))({main,panel,frame,profile,root,ext,host,win,obs,wait,until,click,check,log,shot,out,cues,starts,nav,page});
 ev.result='PASS';ev.stage='finished';await persist();
}
let finished=false;function exitQA(code,err){if(finished)return;finished=true;(async()=>{if(err){ev.result='FAIL';ev.reason=err.message;ev.stack=String(err.stack||'').slice(0,1100);try{if(win)ev.page=(await main('document.body.innerText')).slice(-1500)}catch{}console.error(err)}try{if(socket)socket.terminate();if(obs)await obs.close()}catch{}await persist();app.exit(code)})()}
setTimeout(()=>exitQA(3,new Error('Fixture timeout')),85000).unref();
// Run unmodified tagged application entry. Suppressed OS-only window/tray/hotkey/HID interactions do not alter extension routes.
async function verifyCold() {
  const prior=JSON.parse(fs.readFileSync(path.join(profile,'fixture-reopen.json')));
  await until(()=>win&&!win.isDestroyed(),'hidden window');await until(()=>exists('#navExtensions'),'renderer UI');
  await click('#navExtensions');await until(()=>exists(nav),'already installed Camera FX');
  await until(async()=> (await main('window.api.getExtensionDetails("sidetone-camera-fx")'))?.extension?.status==='ready','enabled on boot',15000);
  await click(nav);await until(()=>frame(),'existing panel');await until(()=>panel('document.getElementById("status-pill-text")?.innerText.toLowerCase()==="ready"'),'actual ready');
  const pc=k=>panel('document.getElementById('+JSON.stringify(k)+').click();true');
  await pc('tab-sync');await until(()=>panel('document.getElementById("links-range").innerText==="1–25 of 28"'),'restored library');await pc('links-next');
  await until(()=>panel('document.getElementById("links-sound").value==='+JSON.stringify(prior.sound)),'exact prior sound ID');
  check('new-process-saved-choice',await panel('document.getElementById("links-effect").value')==='boss-intro');
  await pc('tab-advanced');await until(()=>panel('!document.getElementById("hostsettings-offset").disabled'),'live settings response');
  check('new-process-saved-timing',await panel('document.getElementById("hostsettings-offset").value')==='80');
  check('cold-profile-not-visible',!win.isVisible());
  ev.result='PASS';ev.stage='cold-readback';ev.processId=process.pid;await persist();app.exit(0);
}
require(path.join(host,'dist','electron','main.js'));(cold?verifyCold():run()).then(()=>exitQA(0),e=>exitQA(2,e));
