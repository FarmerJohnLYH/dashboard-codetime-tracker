const {test}=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {Storage}=require('../src/storage');
async function harness(t,{nontext=false,seed=[],prepare,sharedRoot}={}){
 const root=sharedRoot || await fs.mkdtemp(path.join(os.tmpdir(),'dashboard-life-')),callbacks={},messages=[],errors=[],infos=[],warnings=[],disposables=[];
 if(seed.length)await new Storage(root,'prior').save(seed);
 const event=k=>fn=>{callbacks[k]=fn;return {dispose(){}}};let pane,interval,input,choice='Task',status,destination;const settings={idleMinutes:5},updates=[];
 const doc={uri:{scheme:'file',fsPath:'/a/main.c',toString:()=> 'file:///a/main.c'}};
 const v={ConfigurationTarget:{Global:1,Workspace:2},TextEditorSelectionChangeKind:{Keyboard:1,Mouse:2,Command:3},Uri:{joinPath:()=>({}),file:fsPath=>({fsPath})},StatusBarAlignment:{Left:1,Right:2},ViewColumn:{Active:1},window:{activeTextEditor:{document:doc},state:{focused:true},createStatusBarItem:(alignment,priority)=>status={alignment,priority,show(){},dispose(){}},onDidChangeActiveTextEditor:event('editor'),onDidChangeWindowState:event('focus'),onDidChangeTextEditorSelection:event('selection'),onDidChangeTextEditorVisibleRanges:event('scroll'),showErrorMessage:m=>errors.push(m),showInputBox:async()=>input,showSaveDialog:async()=>destination,showInformationMessage:m=>infos.push(m),showWarningMessage:m=>warnings.push(m),showQuickPick:async()=>choice,createWebviewPanel:()=>pane={active:true,visible:true,webview:{postMessage:d=>messages.push(d),onDidReceiveMessage:event('message')},onDidDispose:event('dispose'),onDidChangeViewState:event('view'),reveal(){}}},workspace:{fs:{writeFile:(uri,bytes)=>fs.writeFile(uri.fsPath,bytes)},getWorkspaceFolder:()=>({name:'a',uri:{toString:()=> 'file:///a'}}),getConfiguration:()=>({get:(key,fallback)=>settings[key]??fallback,update:async(key,value,target)=>{settings[key]=value;updates.push({key,value,target});}}),onDidChangeConfiguration:event('config'),onDidSaveTextDocument:event('save'),onDidChangeTextDocument:event('edit')},commands:{registerCommand:(k,fn)=>{callbacks[k]=fn;return {dispose(){}}}}};
 if(nontext){v.TabInputText=class{};v.window.tabGroups={activeTabGroup:{activeTab:{input:{}}}};}
 prepare?.(v,event);
 const load=Module._load,si=global.setInterval,ci=global.clearInterval;delete require.cache[require.resolve('../src/extension')];Module._load=function(id,...rest){return id==='vscode'?v:load.call(this,id,...rest)};const ext=require('../src/extension');Module._load=load;
 global.setInterval=fn=>{interval=fn;return 1};global.clearInterval=()=>{};
 const context={globalStorageUri:{fsPath:root},extensionPath:path.resolve(__dirname,'..'),subscriptions:disposables};await ext.activate(context);
 t.after(async()=>{await ext.deactivate();global.setInterval=si;global.clearInterval=ci;if(!sharedRoot)await fs.rm(root,{recursive:true,force:true});});
 return {root,v,settings,updates,callbacks,ext,context,messages,errors,infos,warnings,destination:x=>destination=x,get pane(){return pane},get status(){return status},input:x=>input=x,choice:x=>choice=x,tick:()=>interval(),open:()=>callbacks['dashboard.open'](),ready:()=>callbacks.message({type:'ready'}),edit:()=>callbacks.edit({document:doc,contentChanges:[{text:'x',rangeLength:0,range:{start:{line:0},end:{line:0}}}]})};
}
function statusRow(id,date,dwell){
 const start=new Date(date+'T00:00:00').getTime();
 return {id,day:date,uri:'file:///history/'+id+'.c',path:'/history/'+id+'.c',project:'file:///history/'+id,projectName:id,start,end:start+dwell,dwell,active:0,added:0,deleted:0,linesAdded:0,linesDeleted:0,undo:0,redo:0};
}
test('lifecycle regressions',async t=>{
 await t.test('concurrent open requests create one panel and close during read is safe',async t=>{const h=await harness(t);h.edit();await Promise.all([h.open(),h.open()]);const original=Storage.prototype.read;let release,entered;const enter=new Promise(r=>entered=r);Storage.prototype.read=async function(d){entered();await new Promise(r=>release=r);return original.call(this,d)};try{const pending=h.ready();await enter;h.callbacks.dispose();release();await pending;assert.equal(h.messages.length,0);assert.equal(h.errors.length,0);}finally{Storage.prototype.read=original;}});
 await t.test('late previous-date response cannot overwrite newer date',async t=>{const h=await harness(t);h.edit();await h.open();await h.ready();const original=Storage.prototype.read;let release,entered;const enter=new Promise(r=>entered=r);Storage.prototype.read=async function(d){if(d==='2026-10-01'){entered();await new Promise(r=>release=r);}return original.call(this,d)};try{const old=h.callbacks.message({type:'date',value:'2026-10-01'});await enter;await h.callbacks.message({type:'date',value:'2026-10-02'});release();await old;assert.equal(h.messages.at(-1).date,'2026-10-02');}finally{Storage.prototype.read=original;}});
 await t.test('actual deactivate/reactivate preserves history and aliases; removed task messages are ignored',async t=>{const h=await harness(t);h.edit();await h.open();await h.ready();h.input('改名');await h.callbacks.message({type:'edit',project:'file:///a',field:'alias'});h.input('DEMO-123');h.choice('SubTask');await h.callbacks.message({type:'edit',project:'file:///a',field:'task'});await h.ext.deactivate();await h.ext.activate(h.context);await h.open();await h.ready();assert.equal(h.messages.at(-1).groups[0].name,'改名');assert.equal(h.messages.at(-1).groups[0].task,undefined);assert.equal((await new Storage(h.root).metadata())['file:///a'].task,undefined);assert.equal(h.messages.at(-1).groups[0].added,1);});
 await t.test('cancel dialogs and unknown projects never change metadata',async t=>{const h=await harness(t);h.edit();await h.open();await h.ready();h.input(undefined);await h.callbacks.message({type:'edit',project:'file:///a',field:'alias'});h.input('ABC-1');h.choice(undefined);await h.callbacks.message({type:'edit',project:'file:///a',field:'task'});await h.callbacks.message({type:'edit',project:'file:///unknown',field:'alias'});assert.deepEqual(await new Storage(h.root).metadata(),{});});
 await t.test('invalid messages and impossible dates do not crash or change view',async t=>{const h=await harness(t);await h.open();await h.ready();const before=h.messages.length;for(const m of [null,[],{type:'date',value:'2026-99-01'},{type:'date',value:'../../x'},{type:'edit',project:{},field:'alias'}])await h.callbacks.message(m);assert.equal(h.messages.length,before);assert.equal(h.errors.length,0);});
 await t.test('Dashboard view stops attribution while split editor remains visible',async t=>{const h=await harness(t),real=Date.now;let time=real();Date.now=()=>time;try{time+=1000;h.edit();await h.open();time+=10000;h.tick();await h.ready();const g=h.messages.at(-1).groups[0];assert(g.dwell<2000);assert.equal(g.added,1);}finally{Date.now=real;}});
 await t.test('save failure is retryable and only reported once',async t=>{const h=await harness(t);h.edit();await h.open();const orig=Storage.prototype.save;Storage.prototype.save=async()=>{throw Error('disk full')};try{await h.ready();await h.ready();assert.equal(h.errors.filter(x=>x.includes('disk full')).length,1);}finally{Storage.prototype.save=orig;}await h.ready();assert.equal(h.messages.at(-1).groups[0].added,1);});
 await t.test('ticks during slow writes are not lost or written concurrently',async t=>{const h=await harness(t);h.edit();await h.open();const orig=Storage.prototype.save;let release,entered,count=0,active=0,peak=0;const enter=new Promise(r=>entered=r);Storage.prototype.save=async function(rows){active++;peak=Math.max(peak,active);try{if(++count===1){entered();await new Promise(r=>release=r);}await orig.call(this,rows);}finally{active--;}};try{const pending=h.ready();await enter;for(let i=0;i<50;i++){h.edit();h.tick();}release();await pending;await h.ready();assert.equal(h.messages.at(-1).groups[0].added,51);assert.equal(peak,1);}finally{Storage.prototype.save=orig;}});
 await t.test('only foreground current-editor activity extends active time',async t=>{const h=await harness(t),real=Date.now;let time=real();Date.now=()=>time;try{h.callbacks.selection({textEditor:h.v.window.activeTextEditor});time+=1000;h.callbacks.scroll({textEditor:h.v.window.activeTextEditor});h.callbacks.selection({textEditor:{document:{uri:{toString:()=> 'file:///other'}}}});h.v.window.state.focused=false;h.callbacks.focus();h.callbacks.selection({textEditor:h.v.window.activeTextEditor});h.callbacks.config();h.v.window.state.focused=true;h.callbacks.focus();h.edit();await h.open();await h.ready();assert.equal(h.errors.length,0);assert(h.messages.at(-1).groups[0].active<=h.messages.at(-1).groups[0].dwell);}finally{Date.now=real;}});
 await t.test('nontext tabs and unsupported documents create no time or edits',async t=>{const h=await harness(t,{nontext:true});h.callbacks.editor();h.tick();h.callbacks.edit({document:{uri:{scheme:'untitled'}},contentChanges:[{}]});await h.open();await h.ready();assert.equal(h.messages.at(-1).groups.length,0);});

 await t.test('old-day pruning never overwrites a full day with one retained session',async t=>{const h=await harness(t),real=Date.now;let time=real();const firstDay=require('../src/core').day(time);Date.now=()=>time;try{h.edit();h.v.window.state.focused=false;h.callbacks.focus();time+=1000;h.v.window.state.focused=true;h.callbacks.focus();h.edit();await h.open();await h.ready();const before=(await new Storage(h.root).read(firstDay)).rows.reduce((s,r)=>s+r.added,0);time+=3*86400000;h.tick();await h.ready();h.tick();await h.ready();assert.equal((await new Storage(h.root).read(firstDay)).rows.reduce((s,r)=>s+r.added,0),before);}finally{Date.now=real;}});

 await t.test('right status starts at zero and remains a dashboard shortcut',async t=>{
  const h=await harness(t,{nontext:true});
  assert.equal(h.status.alignment,h.v.StatusBarAlignment.Right);
  assert.equal(h.status.text,'$(code) 00:00');assert.equal(h.status.command,'dashboard.open');
  await h.open();assert(h.pane);
 });
 await t.test('startup sums all today projects using dwell and ignores the viewed historical day',async t=>{
  const date=require('../src/core').day(Date.now());
  const h=await harness(t,{nontext:true,seed:[statusRow('a',date,60*60000),statusRow('b',date,65*60000+59999),statusRow('old','2020-01-01',12*3600000)]});
  assert.equal(h.status.text,'$(code) 02:05');
  await h.open();await h.callbacks.message({type:'date',value:'2020-01-01'});
  assert.equal(h.status.text,'$(code) 02:05');
 });
 await t.test('timer includes live time once, updates other windows and restores after restart',async t=>{
  const real=Date.now;let now=new Date(2026,10,24,9).getTime();Date.now=()=>now;
  try{
   const h=await harness(t,{seed:[statusRow('history','2026-11-24',59*60000)]});
   for(let i=0;i<6;i++){now+=10000;await h.tick();}
   assert.equal(h.status.text,'$(code) 01:00');
   await h.open();await h.ready();await h.tick();assert.equal(h.status.text,'$(code) 01:00');
   await new Storage(h.root,'other-window').save([statusRow('other','2026-11-24',30*60000)]);
   await h.tick();assert.equal(h.status.text,'$(code) 01:30');
   await h.ext.deactivate();await h.ext.activate(h.context);assert.equal(h.status.text,'$(code) 01:30');
  }finally{Date.now=real;}
 });
 await t.test('status resets at local midnight rather than showing yesterday total',async t=>{
  const real=Date.now;let now=new Date(2026,10,24,23,59,55).getTime();Date.now=()=>now;
  try{
   const h=await harness(t,{seed:[statusRow('history','2026-11-24',2*3600000)]});assert.equal(h.status.text,'$(code) 02:00');
   now+=10000;await h.tick();assert.equal(h.status.text,'$(code) 00:00');
   for(let i=0;i<6;i++){now+=10000;await h.tick();}assert.equal(h.status.text,'$(code) 00:01');
  }finally{Date.now=real;}
 });
 await t.test('out-of-order status reads and deactivation never overwrite current display',async t=>{
  const h=await harness(t,{nontext:true}),orig=Storage.prototype.read;let release,entered;
  const enter=new Promise(r=>entered=r);let calls=0;
  Storage.prototype.read=async function(date){if(++calls===1){entered();await new Promise(r=>release=r);return {rows:[statusRow('stale',date,9*3600000)],warnings:[]};}return orig.call(this,date);};
  try{
   const old=h.tick();await enter;await h.tick();assert.equal(h.status.text,'$(code) 00:00');
   release();await old;assert.equal(h.status.text,'$(code) 00:00');
   calls=0;const pending=h.tick();await new Promise(r=>setImmediate(r));const item=h.status;
   await h.ext.deactivate();release();await pending;assert.equal(item.text,'$(code) 00:00');
  }finally{Storage.prototype.read=orig;}
 });
 await t.test('failed status reads retain time and report the error without changing the requested format',async t=>{
  const date=require('../src/core').day(Date.now()),h=await harness(t,{nontext:true,seed:[statusRow('history',date,3600000)]}),orig=Storage.prototype.read;
  Storage.prototype.read=async()=>{throw Error('read denied')};
  try{await h.tick();assert.equal(h.status.text,'$(code) 01:00');assert(h.status.tooltip.includes('read denied'));assert(h.errors.some(e=>e.includes('read denied')));}finally{Storage.prototype.read=orig;}
  await h.tick();assert.equal(h.status.text,'$(code) 01:00');
 });

 await t.test('keyboard selection is counted once; mouse, commands, background and bulk replacements stay separate',async t=>{
  const h=await harness(t),editor=h.v.window.activeTextEditor;
  h.callbacks.selection({textEditor:editor,kind:1,selections:[{},{}]});
  h.callbacks.selection({textEditor:editor,kind:2});
  h.callbacks.selection({textEditor:editor,kind:3});
  h.callbacks.selection({textEditor:editor});
  h.edit();h.callbacks.save(editor.document);
  h.callbacks.selection({textEditor:{document:{uri:{toString:()=> 'file:///other'}}},kind:1});
  h.v.window.state.focused=false;h.callbacks.focus();h.callbacks.selection({textEditor:editor,kind:1});
  await h.open();await h.ready();const g=h.messages.at(-1).groups[0];
  assert.equal(g.keyboardEvents,1);assert.equal(g.mouseEvents,1);assert.equal(g.changeEvents,1);assert.equal(g.saves,1);
 });
 await t.test('merged alias edits apply to all member paths; removed Jira editing cannot change history',async t=>{
  const date=require('../src/core').day(Date.now());
  const seed=[statusRow('one',date,1000),statusRow('two',date,2000)].map(r=>({...r,projectName:'same'}));
  const h=await harness(t,{nontext:true,seed});await h.open();await h.ready();
  assert.equal(h.messages.at(-1).groups.length,1);
  h.input('merged');await h.callbacks.message({type:'edit',project:seed[0].project,field:'alias'});
  h.input('DEMO-77');await h.callbacks.message({type:'edit',project:seed[0].project,field:'task'});
  const meta=await new Storage(h.root).metadata();
  for(const r of seed){assert.equal(meta[r.project].alias,'merged');assert.equal(meta[r.project].task,undefined);}
  await h.ext.deactivate();await h.ext.activate(h.context);await h.open();await h.ready();
  const groups=h.messages.at(-1).groups;assert.equal(groups.length,1);assert.equal(groups[0].dwell,3000);assert.equal(groups[0].files.length,2);
 });
 await t.test('EPERM exhaustion keeps live edits visible with a warning and later flush persists them once',async t=>{
  const h=await harness(t);h.edit();await h.open();const orig=Storage.prototype.save;
  Storage.prototype.save=async()=>{throw Object.assign(Error('EPERM: operation not permitted, rename'),{code:'EPERM'});};
  try{await h.ready();await h.ready();assert.equal(h.messages.at(-1).groups[0].added,1);assert(h.messages.at(-1).warnings.some(w=>w.includes('尚未保存')));assert.equal(h.errors.length,1);}
  finally{Storage.prototype.save=orig;}
  await h.ready();assert.equal(h.messages.at(-1).warnings.length,0);assert.equal(h.messages.at(-1).groups[0].added,1);
  assert.equal((await new Storage(h.root).read(require('../src/core').day(Date.now()))).rows.reduce((n,r)=>n+r.added,0),1);
 });

 await t.test('export button directly writes all-history raw JSON including live data without counting it twice',async t=>{
  const h=await harness(t);h.edit();await h.open();await h.ready();
  h.choice({scope:'day'});const output=path.join(h.root,'export.json');h.destination({fsPath:output});
  await h.callbacks.message({type:'export'});
  const data=JSON.parse(await fs.readFile(output,'utf8'));assert.equal(data.schemaVersion,1);assert.equal(data.scope.kind,'all');
  assert.equal(data.records.reduce((n,r)=>n+r.added,0),1);assert.equal(data.records[0].uri,'file:///a/main.c');assert.equal(h.infos.length,1);
 });
 await t.test('export always includes all history regardless of selected day and never opens a scope picker',async t=>{
  const today=require('../src/core').day(Date.now());const h=await harness(t,{nontext:true,seed:[statusRow('old','2020-01-01',1000),statusRow('today',today,2000)]});
  await h.open();await h.callbacks.message({type:'date',value:'2020-01-01'});
  const output=path.join(h.root,'export.json');h.destination({fsPath:output});h.choice({scope:'day'});
  h.v.window.showQuickPick=()=>{throw Error('Unexpected scope picker');};await h.callbacks['dashboard.export']();let data=JSON.parse(await fs.readFile(output,'utf8'));assert.deepEqual(data.scope.dates,['2020-01-01',today]);assert.equal(data.records.length,2);
  h.choice({scope:'all'});await h.callbacks['dashboard.export']();data=JSON.parse(await fs.readFile(output,'utf8'));assert.equal(data.records.length,2);
 });
 await t.test('canceling save dialog never writes an export or reports success',async t=>{
  const h=await harness(t);let writes=0;h.v.workspace.fs.writeFile=async()=>writes++;
  h.choice(undefined);await h.callbacks['dashboard.export']();h.choice({scope:'all'});h.destination(undefined);await h.callbacks['dashboard.export']();
  assert.equal(writes,0);assert.equal(h.infos.length,0);assert.equal(h.errors.length,0);
 });
 await t.test('export retains unflushed memory on storage error, reports destination errors, and can retry',async t=>{
  const h=await harness(t);h.edit();h.choice({scope:'all'});const output=path.join(h.root,'export.json');h.destination({fsPath:output});
  const save=Storage.prototype.save;Storage.prototype.save=async()=>{throw Object.assign(Error('EPERM saving records'),{code:'EPERM'});};
  try{await h.callbacks['dashboard.export']();assert.equal(JSON.parse(await fs.readFile(output,'utf8')).records[0].added,1);}finally{Storage.prototype.save=save;}
  const write=h.v.workspace.fs.writeFile;h.v.workspace.fs.writeFile=async()=>{throw Object.assign(Error('ENOSPC export target'),{code:'ENOSPC'});};
  await h.callbacks['dashboard.export']();assert.equal(h.infos.length,1);assert(h.errors.some(e=>e.includes('ENOSPC export target')));
  h.v.workspace.fs.writeFile=write;await h.callbacks['dashboard.export']();assert.equal(h.infos.length,2);
 });
 await t.test('corrupt source records remain intact and export explicitly warns about incomplete data',async t=>{
  const date=require('../src/core').day(Date.now()),h=await harness(t,{seed:[statusRow('good',date,1000)]});
  const broken=path.join(h.root,'records',date,'broken.json');await fs.writeFile(broken,'{');h.choice({scope:'all'});const output=path.join(h.root,'export.json');h.destination({fsPath:output});
  await h.callbacks['dashboard.export']();const data=JSON.parse(await fs.readFile(output,'utf8'));assert.equal(data.warnings.length,1);assert.equal(h.warnings.length,1);assert.equal(h.infos.length,0);assert.equal(await fs.readFile(broken,'utf8'),'{');
 });
 await t.test('concurrent export requests share one dialog and one write',async t=>{
  const h=await harness(t);let release,dialogs=0,writes=0;
  h.v.window.showSaveDialog=async()=>{dialogs++;await new Promise(r=>release=r);return {fsPath:path.join(h.root,'export.json')};};h.destination({fsPath:path.join(h.root,'export.json')});h.v.workspace.fs.writeFile=async()=>writes++;
  const first=h.callbacks['dashboard.export'](),second=h.callbacks['dashboard.export']();release();await Promise.all([first,second]);assert.equal(dialogs,1);assert.equal(writes,1);
 });

 await t.test('short projects always appear; obsolete threshold settings/messages are ignored without changing export',async t=>{
  const date=require('../src/core').day(Date.now()),h=await harness(t,{nontext:true,seed:[statusRow('short',date,60000),statusRow('long',date,120000)]});
  h.settings.timelineMinMinutes=1440;
  await h.open();await h.ready();const data=h.messages.at(-1);assert.equal(data.timeline.visible,2);assert.equal(data.groups.length,2);
  await h.callbacks.message({type:'timelineThreshold',value:1440});assert.equal(h.updates.length,0);assert.equal(h.errors.length,0);
  const output=path.join(h.root,'all.json');h.destination({fsPath:output});await h.callbacks['dashboard.export']();assert.equal(JSON.parse(await fs.readFile(output,'utf8')).records.length,2);
 });
 await t.test('extension manifest removes timeline filter while retaining active-time idle configuration',()=>{
  const properties=require('../package.json').contributes.configuration.properties;
  assert.equal(properties['dashboard.timelineMinMinutes'],undefined);assert.equal(properties['dashboard.idleMinutes'].default,5);
 });
});

test('idle dashboard polling reuses one daily snapshot and never writes or redraws an unchanged view',async t=>{
 const h=await harness(t,{nontext:true});
 await h.open();
 h.edit();
 await h.ready();
 const save=t.mock.method(Storage.prototype,'save');
 const read=t.mock.method(Storage.prototype,'read');
 const count=h.messages.length;
 for (let i=0;i<6;i++) await h.tick();
 assert.equal(save.mock.callCount(),0);
 assert.equal(read.mock.callCount(),6);
 assert.equal(h.messages.length,count);
 const date=h.messages.at(-1).date;
 const other=new Storage(h.root,'peer');
 await other.save([statusRow('external',date,61000)]);
 await h.tick();
 assert.equal(h.messages.length,count+1);
 assert.equal(h.status.text,'$(code) 00:01');
 const view=h.messages.at(-1);
 assert.equal(view.groups.length,2);
 assert(!('rows' in view));
 assert(!('files' in view.timeline.buckets[0].items[0]));
 await other.patch('file:///a','alias',{alias:'New name'});
 await h.tick();
 assert(h.messages.at(-1).groups.some(g=>g.name==='New name'));
});

test('large checkpoints seal before new edits and survive midnight and clock rollback',async t=>{
 const date=require('../src/core').day;
 let now=new Date(2026,9,15,9,0,0).getTime();
 t.mock.method(Date,'now',()=>now);
 const h=await harness(t,{nontext:true});
 await h.open();
 await h.ready();
 const first=date(now);
 for (let i=0;i<520;i++) {
  h.callbacks.save({uri:{scheme:'file',fsPath:'/a/'+i,toString:()=>'file:///a/'+i}});
 }
 await h.tick();
 assert.equal(h.messages.at(-1).groups[0].saves,520);
 h.edit();
 await h.tick();
 assert.equal(h.messages.at(-1).groups[0].added,1);
 now+=3*86400000;
 await h.tick();
 assert.equal(h.messages.at(-1).date,date(now));
 assert.equal(h.messages.at(-1).groups.length,0);
 now-=3*86400000;
 h.edit();
 await h.tick();
 const rows=(await new Storage(h.root).read(first)).rows;
 assert.equal(rows.reduce((n,r)=>n+r.saves,0),520);
 assert.equal(rows.reduce((n,r)=>n+r.added,0),2);
 assert.equal(h.messages.at(-1).groups[0].added,2);
 assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
});

test('file URI uses local streaming export and retains metrics removed from table',async t=>{
 const h=await harness(t), editor=h.v.window.activeTextEditor;
 const file=path.join(h.root,'history.json');
 h.destination({scheme:'file',fsPath:file});
 h.v.workspace.fs.writeFile=()=>{throw Error('Unexpected virtual write');};
 h.callbacks.selection({kind:1,textEditor:editor});
 h.callbacks.save(editor.document);
 h.edit();
 await h.callbacks['dashboard.export']();
 const record=JSON.parse(await fs.readFile(file,'utf8')).records[0];
 assert.equal(record.keyboardEvents,1);
 assert.equal(record.changeEvents,1);
 assert.equal(record.saves,1);
 assert.equal(typeof record.active,'number');
 assert.deepEqual(h.errors,[]);
});

// A webview or terminal tab can leave a split text editor in activeTextEditor.
// Model tabs, editor and window focus independently and drive the real host timer.
function resource(value) {
 const url=new URL(value);
 return {scheme:url.protocol.slice(0,-1),authority:url.host,path:url.pathname,fsPath:url.pathname,toString:()=>value};
}
const localRoot='file:///work', remoteRoot='vscode-remote://ssh-remote+dev/home/repo';
const folder=value=>({uri:resource(value),name:value.split('/').at(-1)});

async function projectWindow(t, roots, initialFile, shared) {
 const clock=shared || {now:new Date(2026,10,24,9).getTime()};
 if(!shared)t.mock.method(Date,'now',()=>clock.now);
 const h=await harness(t,{sharedRoot:shared?.root,prepare(v,event){
  v.TabInputText=class {constructor(uri){this.uri=uri;}};
  v.TabInputTextDiff=class {constructor(original,modified){this.original=original;this.modified=modified;}};
  v.TabInputNotebook=class {constructor(uri){this.uri=uri;}};
  v.TabInputNotebookDiff=class {constructor(original,modified){this.original=original;this.modified=modified;}};
  v.TabInputWebview=class {viewType='agent.chat';};
  v.TabInputTerminal=class {};
  const uri=initialFile && resource(initialFile);
  v.window.activeTextEditor=uri ? {document:{uri}} : undefined;
  v.window.tabGroups={
   activeTabGroup:{activeTab:{input:uri ? new v.TabInputText(uri) : new v.TabInputWebview()}},
   onDidChangeTabs:event('tabs'),onDidChangeTabGroups:event('groups')
  };
  v.workspace.workspaceFolders=roots.map(folder);
  v.workspace.getWorkspaceFolder=uri=>v.workspace.workspaceFolders.find(f=>
   uri.toString()===f.uri.toString() || uri.toString().startsWith(f.uri.toString()+'/'));
  v.workspace.onDidChangeWorkspaceFolders=event('folders');
 }});
 const {v,callbacks}=h;
 function tab(input) {
  v.window.tabGroups.activeTabGroup.activeTab=input ? {input} : undefined;
  callbacks.tabs({opened:[],closed:[],changed:[]});
 }
 function focus(focused) {
  v.window.state={focused};
  callbacks.focus(v.window.state);
 }
 async function advance(ticks=1) {
  for(let i=0;i<ticks;i++){clock.now+=10000;await h.tick();}
 }
 async function read() {
  const {rows,warnings}=await new Storage(h.root).read('2026-11-24');
  assert.deepEqual(warnings,[]);
  assert.deepEqual(h.errors,[]);
  return rows;
 }
 return {h,v,callbacks,tab,focus,advance,read};
}

test('project dwell: focused Agent, terminal and empty editor count a single remote root without inventing files',async t=>{
 const {h,v,tab,advance,read}=await projectWindow(t,[remoteRoot]);
 await advance(2);
 tab(new v.TabInputTerminal());
 await advance(2);
 tab(undefined);
 await advance(2);
 assert.equal(h.status.text,'$(code) 00:01');
 const rows=await read();
 assert.equal(rows.reduce((sum,r)=>sum+r.dwell,0),60000);
 for(const row of rows){
  assert.equal(row.kind,'project');
  assert.equal(row.project,remoteRoot);
  assert.equal(row.projectName,'repo');
  assert.equal(row.uri,'');
  assert.equal(row.path,'');
  assert.equal(row.active,0);
  assert.equal(row.keyboardEvents,0);
  assert.equal(row.changeEvents,0);
  assert.equal(row.saves,0);
 }
 await h.open();
 await h.ready();
 await advance(2);
 const {groups,timeline}=h.messages.at(-1);
 assert.equal(groups.length,1);
 assert.equal(groups[0].dwell,60000);
 assert.equal(groups[0].projectDwell,60000);
 assert.deepEqual(groups[0].files,[]);
 assert.equal(timeline.buckets[0].items[0].fileCount,0);
 assert.equal(timeline.buckets[0].items[0].dwell,60000);
});

test('project dwell: sidebar, duplicate tab events, window switches and Dashboard never double count',async t=>{
 const {h,v,tab,callbacks,advance,focus}=await projectWindow(t,[localRoot,remoteRoot],localRoot+'/app.js');
 await advance();
 // A sidebar retains the active text tab. Duplicate events must not split its time.
 callbacks.editor(v.window.activeTextEditor);
 callbacks.tabs({opened:[],closed:[],changed:[]});
 await advance();
 // The webview owns the active tab even though the text editor is still visible.
 tab(new v.TabInputWebview());
 await advance();
 focus(false);
 await advance(3);
 focus(true);
 await advance();
 await h.open();
 await h.ready();
 await advance(2);
 assert.equal(h.messages.at(-1).groups[0].dwell,40000);
 h.pane.active=false;
 callbacks.view({webviewPanel:h.pane});
 await advance(2);
 await h.ready();
 const [g]=h.messages.at(-1).groups;
 assert.equal(g.dwell,60000);
 assert.equal(g.projectDwell,40000);
 assert.deepEqual(g.files.map(f=>[f.path,f.dwell]),[['/work/app.js',20000]]);
 assert.equal(h.status.text,'$(code) 00:01');
});

test('project dwell: a diff follows the modified file, then background edits cannot steal the remembered root',async t=>{
 const {h,v,callbacks,advance,tab}=await projectWindow(t,[localRoot,remoteRoot],localRoot+'/old.c');
 await advance();
 tab(new v.TabInputTextDiff(resource('git:/work/old.c'),resource(remoteRoot+'/new.c')));
 await advance();
 v.window.activeTextEditor=undefined;
 tab(new v.TabInputWebview());
 callbacks.edit({document:{uri:resource(localRoot+'/auto.c')},contentChanges:[
  {text:'generated',rangeLength:0,range:{start:{line:0},end:{line:0}}}
 ]});
 await advance(2);
 await h.open();
 await h.ready();
 const groups=h.messages.at(-1).groups;
 const local=groups.find(g=>g.project===localRoot),remote=groups.find(g=>g.project===remoteRoot);
 assert.equal(local.dwell,10000);
 assert.equal(local.added,9);
 assert.equal(local.files.find(f=>f.path==='/work/auto.c').dwell,0);
 assert(remote,'modified side of remote diff was not tracked');
 assert.equal(remote.dwell,30000);
 assert.equal(remote.projectDwell,20000);
 assert.deepEqual(remote.files.map(f=>[f.path,f.dwell]),[['/home/repo/new.c',10000]]);
});

test('project dwell: an unknown workspace is never guessed and removing a root invalidates the remembered project',async t=>{
 const {v,callbacks,advance,read,tab}=await projectWindow(t,[]);
 await advance();
 assert.deepEqual(await read(),[]);
 const roots=[localRoot,remoteRoot,'file:///other'].map(folder);
 v.workspace.workspaceFolders=roots;
 callbacks.folders({added:roots,removed:[]});
 await advance();
 assert.deepEqual(await read(),[]);
 const uri=resource(remoteRoot+'/main.c');
 v.window.activeTextEditor={document:{uri}};
 tab(new v.TabInputText(uri));
 await advance();
 v.window.activeTextEditor=undefined;
 tab(new v.TabInputWebview());
 await advance();
 v.workspace.workspaceFolders=[roots[0],roots[2]];
 callbacks.folders({added:[],removed:[roots[1]]});
 await advance(2);
 const rows=await read();
 assert.equal(rows.reduce((sum,row)=>sum+row.dwell,0),20000);
 assert(rows.every(row=>row.project===remoteRoot));
});

test('project dwell: timer reconciles missing callbacks after a tab or window focus change',async t=>{
 const {v,advance,read}=await projectWindow(t,[localRoot],localRoot+'/app.js');
 await advance();
 v.window.tabGroups.activeTabGroup.activeTab={input:new v.TabInputWebview()};
 v.window.activeTextEditor=undefined;
 await advance(2);
 const rows=await read();
 assert.equal(rows.reduce((sum,row)=>sum+row.dwell,0),30000);
 assert(rows.some(row=>row.kind==='project' && row.dwell>=10000));
 v.window.state={focused:false};
 await advance();
 const paused=await read();
 await advance(3);
 assert.deepEqual(await read(),paused);
 v.window.state={focused:true};
 await advance(2);
 const resumed=await read();
 assert(resumed.reduce((sum,row)=>sum+row.dwell,0)>paused.reduce((sum,row)=>sum+row.dwell,0));
});

test('project dwell: notebook and notebook diff use real document URIs, never synthetic cell paths',async t=>{
 const {v,tab,advance,read}=await projectWindow(t,[localRoot,remoteRoot]);
 v.window.activeTextEditor={document:{uri:resource('vscode-notebook-cell:/work/demo.ipynb#cell')}};
 tab(new v.TabInputNotebook(resource(localRoot+'/demo.ipynb')));
 await advance();
 tab(new v.TabInputNotebookDiff(resource('git:/work/demo.ipynb'),resource(remoteRoot+'/other.ipynb')));
 await advance(2);
 const rows=await read();
 assert.deepEqual(rows.map(r=>[r.uri,r.project,r.dwell]),[
  [localRoot+'/demo.ipynb',localRoot,10000],
  [remoteRoot+'/other.ipynb',remoteRoot,20000]
 ]);
});

test('project dwell: terminal sidebar retaining a text tab bills once; a group-only switch changes roots immediately',async t=>{
 const {v,callbacks,advance,read}=await projectWindow(t,[localRoot,remoteRoot],localRoot+'/a.c');
 await advance();
 v.window.activeTerminal={name:'shell'};
 callbacks.editor(v.window.activeTextEditor);
 await advance();
 // Changing only the active editor group can leave activeTextEditor stale.
 function switchGroup(input){
  const group={activeTab:{input}};
  v.window.tabGroups.activeTabGroup=group;
  callbacks.groups?.({opened:[],closed:[],changed:[group]});
 }
 switchGroup(new v.TabInputText(resource(remoteRoot+'/b.c')));
 await advance(2);
 switchGroup(new v.TabInputTerminal());
 await advance(2);
 const rows=await read();
 assert.deepEqual(rows.map(r=>[r.project,r.uri,r.dwell]),[
  [localRoot,localRoot+'/a.c',20000],
  [remoteRoot,remoteRoot+'/b.c',20000],
  [remoteRoot,'',20000]
 ]);
});

test('project dwell: a focused Kiro Agent session continues across the editor idle threshold',async t=>{
 const {h,v,tab,advance,read}=await projectWindow(t,[remoteRoot]);
 const agent=new v.TabInputWebview();
 agent.viewType='kiro.agent';
 tab(agent);
 await advance(60);
 assert.equal(h.status.text,'$(code) 00:10');
 const rows=await read();
 assert.equal(rows.reduce((total,r)=>total+r.dwell,0),600000);
 assert(rows.every(r=>r.kind==='project' && !r.active && !r.keyboardEvents && !r.changeEvents));
});

test('project dwell: unsupported folder and document schemes never produce file or project rows',async t=>{
 const {v,tab,advance,read}=await projectWindow(t,['virtual:///work']);
 await advance();
 tab(new v.TabInputText(resource('virtual:///work/scratch.c')));
 await advance();
 tab(new v.TabInputText(resource('untitled:/scratch.c')));
 await advance();
 assert.deepEqual(await read(),[]);
});

test('project dwell: two IDE windows sharing storage count only the foreground window at each handoff',async t=>{
 const shared={now:new Date(2026,10,24,9).getTime(),root:await fs.mkdtemp(path.join(os.tmpdir(),'dashboard-pair-'))};
 t.mock.method(Date,'now',()=>shared.now);
 const {setInterval,clearInterval}=global;
 const a=await projectWindow(t,[localRoot],undefined,shared);
 const b=await projectWindow(t,[remoteRoot],undefined,shared);
 t.after(async()=>{
  // Both harnesses installed their own fake interval for their full lifetimes.
  Object.assign(global,{setInterval,clearInterval});
  await fs.rm(shared.root,{recursive:true,force:true});
 });
 async function handoff(front,back){
  back.focus(false);
  front.focus(true);
  for(let i=0;i<3;i++){
   shared.now+=10000;
   await front.h.tick();
   await back.h.tick();
  }
 }
 await handoff(a,b);
 await handoff(b,a);
 const rows=await a.read();
 assert.equal(rows.length,2);
 for(const root of [localRoot,remoteRoot])assert.equal(rows.find(r=>r.project===root).dwell,30000);
 assert.equal(a.h.status.text,'$(code) 00:01');
 assert.equal(b.h.status.text,'$(code) 00:01');
});

test('project dwell: eight-hour workday reconciles across files, agents, terminal, breaks and report',async t=>{
 const {h,v,tab,advance,focus,read}=await projectWindow(t,[remoteRoot],remoteRoot+'/work.c');
 const editor=v.window.activeTextEditor;
 const minutes=n=>advance(n*6);
 await minutes(75);                     // source file
 await minutes(30);                     // sidebar, same active file
 v.window.activeTextEditor=undefined;
 tab(new v.TabInputWebview());
 await minutes(45);
 tab(new v.TabInputTerminal());
 await minutes(20);
 focus(false);
 await minutes(70);                     // other application and lunch
 focus(true);
 tab(undefined);
 await minutes(40);                     // conversation, all files closed
 tab(new v.TabInputTextDiff(resource('git:/before'),editor.document.uri));
 await minutes(30);
 v.window.activeTextEditor=editor;
 tab(new v.TabInputText(editor.document.uri));
 await minutes(100);
 tab(new v.TabInputWebview());
 await minutes(60);
 await h.open();
 await minutes(10);                     // report excluded
 const rows=await read();
 const sum=rows=>rows.reduce((n,row)=>n+row.dwell,0);
 assert.equal(sum(rows),400*60000);
 assert.equal(sum(rows.filter(r=>r.kind==='project')),165*60000);
 assert.equal(h.status.text,'$(code) 06:40');
 assert(rows.every(r=>r.keyboardEvents===0 && r.project===remoteRoot));
});
