import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../panel.html',import.meta.url),'utf8');
const program=html.match(/<script id="camera-fx-host13">([\s\S]*?)<\/script>/)[1];
const plain=x=>JSON.parse(JSON.stringify(x));
class Target {
  listeners=new Map();children=[];value='';hidden=false;
  get valueAsNumber(){return this.value===''?NaN:Number(this.value);}
  addEventListener(name,fn){let list=this.listeners.get(name)||[];list.push(fn);this.listeners.set(name,list);}
  send(name,event){for(const fn of this.listeners.get(name)||[])fn(event||{target:this});}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
}
function setup() {
  const elements=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(x=>[x[1],new Target()]));
  const el=k=>{assert.ok(elements.has(k),'mounted real DOM element '+k);return elements.get(k);};
  const get=el, win=new Target(), sent=[], timeouts=new Map();let sequence=0;
  win.parent={postMessage(a){sent.push(plain(a));}};
  class Observer {constructor(fn){this.fn=fn;}observe(){}}
  vm.runInNewContext(program,{window:win,document:{readyState:'complete',getElementById:el,createElement:()=>new Target()},MutationObserver:Observer,
    setTimeout(fn){const id=++sequence;timeouts.set(id,fn);return id;},clearTimeout:id=>timeouts.delete(id),console});
  const click=k=>el(k).send('click'),set=(k,v,evt='change')=>{el(k).value=v;el(k).send(evt);};
  const tick=()=>new Promise(r=>setImmediate(r));
  const packet=()=>{assert.equal(sent.length,1);return sent.shift();};
  function reply(q,result,source=win.parent){win.send('message',{source,data:{type:'sidetone.response',payload:{requestId:q.payload.requestId,ok:true,result}}});}
  function fail(q){win.send('message',{source:win.parent,data:{type:'sidetone.response',payload:{requestId:q.payload.requestId,ok:false,error:{message:'unavailable'}}}});}
  function expire(){[...timeouts.values()].forEach(f=>f());timeouts.clear();}
  async function load(choices={},name='first'){
    click('links-refresh');const q=packet();assert.equal(q.type,'sidetone.getSoundLibrary');const offset=q.payload.offset;
    reply(q,{sounds:[{id:name,name:'Sound '+name}],choices,total:4,offset,limit:25,nextOffset:offset<3?offset+1:null});await tick();
  }
  return {el,get,win,sent,expire,load,click,set,tick,packet,reply,fail};
}
test('real panel uses returned continuation, not page size; rejects wrong source and request ID and duplicate reply',async()=>{
  const h=setup();await h.load();h.click('links-next');const q=h.packet();assert.equal(q.payload.offset,1);assert.equal(q.payload.limit,25);
  const r={sounds:[{id:'next',name:'Next'}],choices:{},offset:1,total:4,limit:25,nextOffset:2};
  h.reply(q,r,{});h.reply({...q,payload:{requestId:'stranger'}},r);await h.tick();assert.equal(h.el('links-sound').value,'first');
  h.reply(q,r);await h.tick();assert.equal(h.el('links-sound').value,'next');h.reply(q,{...r,sounds:[]});await h.tick();assert.equal(h.el('links-sound').value,'next');
  h.click('links-prev');assert.equal(h.packet().payload.offset,0);
});
test('draft preview never saves, does not drop optional host fields, explicit save/clear wait for ACK',async()=>{
  const h=setup(),old={action:'censored',durationMs:1100,'censoredBox.x':0.5};await h.load({first:old});
  h.set('links-effect','boss-intro');h.click('links-test');let q=h.packet();assert.equal(q.type,'sidetone.testChoice');assert.deepEqual(q.payload.choice,{...old,action:'boss-intro'});
  h.reply(q,{soundId:'first',tested:true});await h.tick();assert.equal(h.sent.length,0);assert.equal(h.el('links-save').disabled,false);
  h.click('links-save');q=h.packet();assert.equal(q.type,'sidetone.saveChoice');assert.match(h.el('links-draft').textContent,/Unsaved/);h.reply(q,{soundId:'first',choice:q.payload.choice});await h.tick();
  assert.equal(h.el('links-save').disabled,true);assert.match(h.el('links-draft').textContent,/Saved/);
  h.set('links-effect','');h.click('links-save');q=h.packet();assert.equal(q.payload.choice,null);h.reply(q,{soundId:'first',choice:null});await h.tick();assert.match(h.el('links-draft').textContent,/No saved choice/);
});
test('custom code and optional fields survive page changes; conflicting external update is not overwritten',async()=>{
  const h=setup();await h.load({first:{action:'boss-intro',bossName:'name'}});h.set('links-effect','custom');h.set('links-preset','amber','input');await h.load({first:{action:'boss-intro',bossName:'changed elsewhere'}});
  assert.equal(h.el('links-preset').value,'amber');assert.equal(h.el('links-save').disabled,true);assert.match(h.el('links-draft').textContent,/saved choice changed/);h.click('links-save');assert.equal(h.sent.length,0);
  h.click('links-discard');assert.equal(h.el('links-effect').value,'boss-intro');
});
test('old host / timeout: explicit legacy directions, no write replay, late replies cannot announce success',async()=>{
  const h=setup();h.click('links-refresh');const probe=h.packet();h.expire();await h.tick();assert.equal(h.el('links-fallback').hidden,false);assert.equal(h.el('links-editor').disabled,true);
  h.reply(probe,{});await h.tick();assert.equal(h.el('links-editor').disabled,true);await h.load();
  h.set('links-effect','boss-intro');h.click('links-save');const q=h.packet();h.expire();await h.tick();h.reply(q,{soundId:'first',choice:q.payload.choice});await h.tick();
  assert.equal(h.sent.length,0);assert.match(h.el('links-status').textContent,/Refresh/);assert.equal(h.el('links-effect').value,'boss-intro');
});
test('invalid pagination never advances; unknown response or rejection leaves draft intact',async()=>{
  const h=setup();await h.load();h.set('links-effect','boss-intro');h.click('links-next');let q=h.packet();h.reply(q,{sounds:[],choices:{},offset:1,total:4,nextOffset:1});await h.tick();
  assert.equal(h.el('links-sound').value,'first');assert.equal(h.el('links-fallback').hidden,false);await h.load();h.click('links-save');q=h.packet();h.fail(q);await h.tick();assert.match(h.el('links-draft').textContent,/Unsaved/);
});
test('flash, custom and capture previews are not available through quick draft; legacy form itself never saves',async()=>{
  const h=setup();await h.load();for(const id of ['flashbang','custom','buffering']){h.set('links-effect',id);h.click('links-test');assert.equal(h.sent.length,0);}
  h.click('links-form');const q=h.packet();assert.equal(q.type,'sidetone.openChoiceForm');assert.equal(q.payload.soundId,'first');assert.equal('choice' in q.payload,false);
  h.reply(q,{soundId:'first',opened:true});await h.tick();assert.equal(h.el('links-editor').disabled,true);
});
test('timing read uses empty patch; writes only explicit validated changed field; failure retains edit',async()=>{
  const h=setup();h.click('hostsettings-read');let q=h.packet();assert.deepEqual(q.payload.patch,{});h.reply(q,{settings:{overlayOffsetMs:0},status:'ready'});await h.tick();
  h.set('hostsettings-offset','999','input');h.click('hostsettings-save');assert.equal(h.sent.length,0);h.set('hostsettings-offset','90','input');
  h.click('hostsettings-save');q=h.packet();assert.deepEqual(q.payload.patch,{overlayOffsetMs:90});h.fail(q);await h.tick();assert.equal(h.el('hostsettings-offset').value,'90');
  h.click('hostsettings-read');q=h.packet();h.reply(q,{settings:{overlayOffsetMs:0},status:'ready'});await h.tick();assert.equal(h.el('hostsettings-offset').value,'90');
  h.click('hostsettings-save');q=h.packet();h.reply(q,{settings:{overlayOffsetMs:90},status:'ready'});await h.tick();assert.equal(h.el('hostsettings-save').disabled,true);
});
