const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');const {JSDOM}=require('jsdom');const {summarize}=require('../src/core');const {timeline}=require('../src/timeline');
test('real page script supports table/timeline, rename messages, dates and escaping',async()=>{const messages=[];const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously',beforeParse(w){w.acquireVsCodeApi=()=>({postMessage:m=>messages.push(m),getState:()=>null,setState(){}})}});const w=dom.window,d=w.document;const r={id:'1',project:'file:///a',projectName:'<img src=x onerror=alert(1)>',name:'Audio',path:'F:\\audio\\a.c',uri:'file:///a/a.c',start:Date.now(),end:Date.now()+10000,dwell:10000,active:10000,added:5,deleted:5};w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',rows:[r],timeline:timeline([r]),groups:summarize([r],{})}}));assert(d.querySelector('table'));assert.equal(d.querySelector('img'),null);d.querySelector('[data-expand]').click();assert(d.body.textContent.includes(r.path));d.querySelector('[data-alias]').click();assert.equal(messages.at(-1).field,'alias');assert.equal(d.querySelector('[data-task]'),null);d.getElementById('export').click();assert.equal(messages.at(-1).type,'export');d.getElementById('timelineTab').click();assert(d.querySelector('.timeline'));assert.equal(d.querySelector('table'),null);assert.equal(d.querySelector('[data-event]'),null);assert.equal(d.querySelector('.project-detail'),null);assert(!d.getElementById('content').textContent.includes(r.path));d.getElementById('prev').click();assert.equal(messages.at(-1).value,'2026-11-23');w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-25',rows:[],groups:[]}}));assert(d.body.textContent.includes('当天暂无记录'));for(const label of ['暂停','补录','复制填报清单'])assert(!d.body.textContent.includes(label));dom.window.close();});
test('corrupt restored state falls back and warnings render as text',()=>{const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously',beforeParse(w){w.acquireVsCodeApi=()=>({postMessage(){},getState:()=>({view:'bad',expanded:'bad'}),setState(){}})}});const w=dom.window;w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',rows:[],groups:[],warnings:['<script>bad</script>']}}));assert(w.document.getElementById('tableTab').classList.contains('selected'));assert.equal(w.document.getElementById('warnings').textContent,'<script>bad</script>');assert.equal(w.document.getElementById('warnings').children.length,0);dom.window.close();});

test('merged groups expose workload and legacy unknowns without Jira or worklog columns',()=>{
 const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously'}),w=dom.window,d=w.document;
 const rows=['a','b'].map((project,i)=>({id:project,project,projectName:'same',uri:project,path:'/full/'+project,start:0,end:1000,dwell:1000,active:500,added:3,deleted:1}));
 const send=()=>w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',rows,timeline:timeline(rows),groups:summarize(rows,{a:{task:'ABC-1'}})}}));send();
 assert.equal(d.querySelectorAll('tbody > tr').length,1);assert(!d.body.textContent.includes('合并 2 个路径'));
 assert.equal(d.querySelector('[data-task]'),null);assert(!d.getElementById('content').textContent.includes('ABC-1'));assert(!d.getElementById('content').textContent.includes('Jira'));assert(!d.getElementById('content').textContent.includes('未分配'));
 assert(!d.body.textContent.includes('填报工时'));assert(!d.body.textContent.includes('累计增删'));
 assert(d.body.textContent.includes('— 次'));assert(!d.getElementById('content').textContent.includes('非物理按键总数'));assert.equal(d.querySelectorAll('#content .hint').length,0);
 Object.assign(rows[0],{metricsVersion:2,keyboardEvents:4,saves:1,changeEvents:2});send();
 assert(d.body.textContent.includes('4 * 次'));
 d.querySelector('[data-expand]').click();assert(d.body.textContent.includes('/full/a'));assert(d.body.textContent.includes('/full/b'));
 d.getElementById('timelineTab').click();assert.equal(d.querySelectorAll('article.event-card').length,1);assert.equal(d.querySelector('.project-detail'),null);assert.equal(d.querySelector('[data-event]'),null);

 dom.window.close();
});

test('Compact timeline renders half-hour stamps, project cards, idle cards and table-only project details without filter controls',()=>{
 const messages=[],dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously',beforeParse(w){w.acquireVsCodeApi=()=>({postMessage:m=>messages.push(m),getState:()=>({view:'timeline'}),setState(){}});}}),w=dom.window,d=w.document;
 const base=new Date(2026,10,24,9).getTime(),rows=Array.from({length:6},(_,i)=>({id:String(i),project:'p'+i,projectName:'Project <script>'+i,uri:'file:///'+i,path:'/a/'+i+'.c',start:base+i*60000,end:base+(i+3)*60000,dwell:180000,active:60000,added:1,deleted:0}));
 rows.push({...rows[0],id:'cross',start:base+29*60000,end:base+33*60000,dwell:240000});
 w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',rows,groups:summarize(rows),timeline:timeline(rows)}}));
 assert.deepEqual([...d.querySelectorAll('.bucket-time')].map(el=>el.textContent),['09:00','09:30']);
 assert.equal(d.querySelectorAll('.bucket')[0].querySelectorAll('.event-card').length,7);assert(d.querySelector('.event-strip').classList.contains('cards-4'));
 assert(!d.getElementById('content').textContent.includes('接续上一时段'));assert.equal(d.querySelector('.event-card').textContent.includes('/a/'),false);assert.equal(d.querySelectorAll('#content script').length,0);
 d.querySelector('article.event-card').click();assert.equal(d.querySelector('.project-detail'),null);assert.equal(d.querySelectorAll('.event-card').length,9);
 assert.equal(d.querySelector('#minMinutes'),null);assert.equal(d.querySelector('#applyMin'),null);
 assert.equal(d.querySelectorAll('.idle-card').length,2);assert(d.querySelector('.idle-card').textContent.includes('11分钟'));
 assert.equal(d.querySelector('[data-event]'),null);assert.equal(d.querySelector('[data-close-detail]'),null);
 d.getElementById('tableTab').click();d.querySelector('[data-expand]').click();
 assert(d.querySelector('caption').textContent.includes('2026-11-24'));assert.equal(d.querySelectorAll('.detail-file').length,1);
 assert.equal(d.querySelectorAll('#content script').length,0);
 assert(d.querySelector('.detail-file .dwell').textContent.includes('00:07:00'));
 d.querySelector('[data-expand]').click();assert.equal(d.querySelector('.project-detail'),null);assert.equal(d.activeElement.dataset.expand,'0');

 dom.window.close();
});
test('idle cards disappear at zero/overbooked slots and projects named idle only expand in the table',()=>{
 const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously',beforeParse(w){w.acquireVsCodeApi=()=>({postMessage(){},getState:()=>({view:'timeline'}),setState(){}});}}),w=dom.window,d=w.document;
 for(const dwell of [1800000,2000000]){
  const rows=[{id:'idle-name',project:'p',projectName:'空闲',path:'C:\\work\\main.c',uri:'file:///main.c',start:0,end:1800000,dwell,active:600000}];
  w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',rows,groups:summarize(rows),timeline:timeline(rows)}}));
  assert.equal(d.querySelectorAll('.idle-card').length,0);assert.equal(d.querySelectorAll('article.event-card').length,1);assert.equal(d.querySelector('[data-event]'),null);
  d.getElementById('tableTab').click();d.querySelector('[data-expand]').click();
  assert.equal(d.querySelector('.file-location>strong').textContent,'main.c');d.querySelector('[data-expand]').click();d.getElementById('timelineTab').click();

 }
 dom.window.close();
});

test('compact table keeps four aligned columns across sorting, pagination and refresh',()=>{
 const messages=[];
 const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{
  runScripts:'dangerously',
  beforeParse(w){
   w.acquireVsCodeApi=()=>({postMessage:m=>messages.push(m),getState:()=>({sort:'saves'}),setState(){}});
  }
 });
 const w=dom.window,d=w.document;
 const rows=Array.from({length:105},(_,i)=>({
  project:'a',projectName:'A',uri:'file:///'+i,path:'/a/'+i+'.c',start:0,end:1000,dwell:1000,
  active:900,changeEvents:100,saves:88,metricsVersion:2,keyboardEvents:1,added:3,deleted:1
 }));
 rows.push({...rows[0],project:'b',projectName:'B',keyboardEvents:303});
 const update=()=>w.dispatchEvent(new w.MessageEvent('message',{data:{
  type:'data',date:'2026-12-24',groups:summarize(rows),timeline:require('../src/timeline').compactTimeline(rows)
 }}));
 update();
 assert.deepEqual([...d.querySelectorAll('th')].map(el=>el.textContent),['项目','实际用时','字符增删','键盘活动']);
 assert.equal(d.querySelector('.name').textContent,'A');
 d.querySelector('[data-expand]').click();
 assert.equal(d.querySelectorAll('.detail-file').length,50);
 d.querySelector('[data-more]').click();
 d.querySelector('[data-more]').click();
 assert.equal(d.querySelectorAll('.detail-file').length,105);
 assert.equal(d.querySelector('[data-more]'),null);
 for (const row of d.querySelectorAll('tr')) assert.equal(row.children.length,4);
 assert.doesNotMatch(d.querySelector('table').textContent,/活跃|变更|保存/);
 assert.equal(d.querySelector('tfoot td:last-child').textContent,'408 次');
 d.querySelector('[data-sort="keyboardEvents"]').click();
 assert.equal(d.querySelector('.name').textContent,'B');
 d.querySelector('[data-alias]').click();
 assert.equal(messages.at(-1).project,'b');
 update();
 assert.equal(d.querySelectorAll('.detail-file').length,105);
 assert.equal(d.querySelector('.detail-file .file-location strong').textContent,'0.c');
 d.getElementById('prev').click();
 d.getElementById('prev').click();
 assert.equal(messages.at(-1).value,'2026-12-22');
 dom.window.close();
});

test('project-only foreground time appears once, without a fake file or inflated keyboard total',()=>{
 const dom=new JSDOM(fs.readFileSync('media/index.html','utf8'),{runScripts:'dangerously'});
 const w=dom.window,d=w.document;
 try {
  const start=new Date(2026,10,24,9).getTime();
  const project={id:'p',project:'file:///work',projectName:'work',start,end:start+75000,dwell:75000,
   active:0,kind:'project',uri:'',path:'',metricsVersion:2};
  const send=rows=>w.dispatchEvent(new w.MessageEvent('message',{data:{type:'data',date:'2026-11-24',
   groups:summarize(rows),timeline:require('../src/timeline').compactTimeline(rows)}}));
  send([project]);
  d.querySelector('[data-expand]').click();
  const detail=()=>d.querySelector('.project-time');
  assert.equal(d.querySelectorAll('.detail-file').length,0);
  assert.equal(d.querySelector('.project .dwell').textContent,'00:01:15');
  assert.deepEqual([...detail().cells].map(x=>x.textContent.trim()),['非文件用时','00:01:15','—','—']);
  d.getElementById('timelineTab').click();
  assert.equal(d.querySelector('.event-metrics').textContent,'非文件用时');
  d.getElementById('tableTab').click();
  const files=Array.from({length:53},(_,i)=>({...project,kind:undefined,id:String(i),uri:'file:///work/'+i,
   path:'/work/'+i,start:start+75000+i*1000,end:start+76000+i*1000,dwell:1000,keyboardEvents:1}));
  send([project,...files]);
  assert.equal(d.querySelector('.project .dwell').textContent,'00:02:08');
  assert(d.querySelector('.project').textContent.includes('53 次'));
  d.querySelector('[data-more]').click();
  assert.equal(d.querySelectorAll('.detail-file').length,53);
  assert.equal(d.querySelectorAll('.project-time').length,1);
  assert.equal(detail().cells.length,4);
 } finally { w.close(); }
});
