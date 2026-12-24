// Second pass for the independently staged QA host-ui fixture. No packaged/user instance.
// Run with the tagged host fixture dir and unique, previously verified disposable QA_RUN.
import fs from 'node:fs';import {fileURLToPath} from 'node:url';import path from 'node:path';import {spawn} from 'node:child_process';
import {startMockObs} from './mock-obs.mjs';
const root=path.resolve(process.argv[2]||''), run=process.argv[3]||'';
if(!/^candidate-panel-[a-zA-Z0-9_-]+$/.test(run))throw Error('Use an isolated candidate-panel run');
const profile=path.join(root,'profiles',run),evidence=path.join(root,'evidence',run), receipt=JSON.parse(fs.readFileSync(path.join(evidence,'result.json')));
if(receipt.result!=='PASS'|| !receipt.boundaries?.hiddenWindow || !receipt.boundaries?.mockOBS)throw Error('First pass did not pass');
const config=JSON.parse(fs.readFileSync(path.join(profile,'fixture-reopen.json')));if(!Number.isInteger(config.port)||config.port<1024||!/^fixture-\d+$/.test(config.sound))throw Error('Bad isolated record');
const read=()=>JSON.parse(fs.readFileSync(path.join(profile,'extensions.json')));
if(read().extensions[0]?.settings?.obsUrl!=='ws://127.0.0.1:'+config.port)throw Error('Would contact a non-fixture endpoint');
const mock=await startMockObs({port:config.port,scenes:['Main']});if(mock.port!==config.port){await mock.close();throw Error('Mock did not own saved localhost port');}
const driver=fileURLToPath(new URL('./host13-panel-native-driver.cjs',import.meta.url));
try{
  const bin=path.join(root,'host','node_modules','electron','dist','electron.exe');
  const child=spawn(bin,[driver],{windowsHide:true,env:{...process.env,QA_RUN:run,QA_FIXTURE_ROOT:root,QA_REOPEN:'yes'},stdio:'ignore'});const code=await new Promise((ok,no)=>{child.on('error',no);child.on('exit',ok);});
  const result=JSON.parse(fs.readFileSync(path.join(evidence,'cold-result.json')));console.log(JSON.stringify(result));if(code!==0||result.result!=='PASS')process.exitCode=1;
}finally{await mock.close();}
