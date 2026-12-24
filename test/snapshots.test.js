'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {Storage} = require('../src/storage');
const {buildExport, exportToFile} = require('../src/export');

const today = '2026-11-24', yesterday = '2026-11-23';
const snapshot = {snapshot:true};
const row = (id, dwell=10, day=today) => ({
 id, day, start:1, end:1+dwell, dwell, active:1,
 uri:'file:///a/文档.c', path:'/a/文档.c', project:'file:///a', projectName:'a',
 added:1, deleted:0, linesAdded:0, linesDeleted:0, undo:0, redo:0
});

async function fixture(t) {
 const root = await fs.mkdtemp(path.join(os.tmpdir(),'dashboard-snapshot-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const reads = [];
 const store = new Storage(root,'current',{
  ...fs,
  readFile(file, encoding) {
   reads.push(path.basename(file));
   return fs.readFile(file, encoding);
  }
 });
 return {store, root, reads, dir:path.join(root,'records',today), other:new Storage(root,'other')};
}

test('warm refresh skips local checkpoints and reads only changed sessions', async t => {
 const {store, root, reads, other, dir} = await fixture(t);
 const refresh = () => store.read(today,{excludeSession:true});
 await store.save([row('local')]);
 await other.save([row('a')]);
 await new Storage(root,'fixed').save([row('b',20)]);
 const first = await refresh();
 assert.equal(first.dwell,30);
 assert.deepEqual(reads.sort(),['fixed.json','other.json']);
 reads.length = 0;
 await store.save([row('local',91)]);
 assert.equal((await refresh()).revision,first.revision);
 assert.deepEqual(reads,[]);

 // Replace a file without changing its size, then restore its mtime.
 const file = path.join(dir,'other.json');
 const before = await fs.stat(file);
 await other.save([row('a',11)]);
 await fs.utimes(file,before.atime,before.mtime);
 const next = await refresh();
 assert.notEqual(first.revision,next.revision);
 assert.equal(next.dwell,31);
 assert.deepEqual(reads,['other.json']);
 await fs.unlink(file);
 assert.equal((await refresh()).dwell,20);
 assert.equal((await store.read(today,snapshot)).dwell,111);
 assert.deepEqual((await store.read(today)).rows.map(r=>r.id),['local','b']);
});

test('snapshot totals deduplicate IDs and recover from corrupt or unreadable neighbors', async t => {
 const {store, other, dir} = await fixture(t);
 await store.save([row('shared')]);
 await other.save([row('shared',27)]);
 const file = path.join(dir,'other.json');
 assert.equal((await store.read(today,snapshot)).dwell,27);
 await fs.writeFile(file,'{');
 const damaged = await store.read(today,snapshot);
 assert.equal(damaged.dwell,10);
 assert.equal(damaged.warnings.length,1);
 assert.equal(await fs.readFile(file,'utf8'),'{');
 await other.save([row('other',14)]);
 const original = store.io.readFile;
 store.io.readFile = async () => { throw Object.assign(Error('locked'),{code:'EACCES'}); };
 assert.equal((await store.read(today,snapshot)).warnings.length,1);
 store.io.readFile = original;
 const repaired = await store.read(today,snapshot);
 assert.deepEqual(repaired.warnings,[]);
 assert.equal(repaired.dwell,24);
});

test('metadata remains stable until another window changes a field or legacy file', async t => {
 const {store, other, root, reads} = await fixture(t);
 const refresh = () => store.metadata(snapshot);
 const empty = await refresh();
 assert.equal(await refresh(),empty);
 await other.patch('p','alias',{alias:'one'});
 const first = await refresh();
 assert.equal(first.p.alias,'one');
 reads.length = 0;
 assert.equal(await refresh(),first);
 assert.deepEqual(reads,[]);
 await other.patch('p','alias',{alias:'two'});
 assert.equal((await refresh()).p.alias,'two');
 const file = path.join(root,'projects.json');
 await fs.writeFile(file,JSON.stringify({p:{task:'J-1'}}));
 assert.deepEqual((await refresh()).p,{alias:'two',task:'J-1'});
 await fs.writeFile(file,JSON.stringify({p:{alias:42}}));
 await assert.rejects(refresh,/项目配置损坏/);
 await fs.unlink(file);
 assert.deepEqual(await refresh(),{p:{alias:'two'}});
});

test('export bypasses snapshots and does not evict today while browsing history stays bounded', async t => {
 const {store, reads} = await fixture(t);
 const days = Array.from({length:8},(_,i)=>'2026-11-0'+(i+1));
 await store.save([row('now'), ...days.map(day=>row(day,20,day))]);
 const first = await store.read(today,snapshot);
 for (const day of days) await store.read(day);
 assert.equal((await store.read(today,snapshot)).revision,first.revision);
 assert.equal(reads.length,days.length+1);
 for (const day of days) await store.read(day,snapshot);
 assert.notEqual((await store.read(today,snapshot)).revision,first.revision);
});

test('snapshot fallback without stat always reads the latest data', async t => {
 const {store, other} = await fixture(t);
 delete store.io.stat;
 await other.save([row('x')]);
 assert.equal((await store.read(today,snapshot)).dwell,10);
 await other.save([row('x',17)]);
 assert.equal((await store.read(today,snapshot)).dwell,17);
});

test('streamed local exports match buffered JSON for full, daily and empty scopes', async t => {
 const {store, root, dir} = await fixture(t);
 const many = Array.from({length:400},(_,i)=>row(String(i),10,yesterday));
 await store.save([...many,row('0')]);
 await store.patch('file:///a','alias',{alias:'中文 "A"\n'});
 await store.patch('file:///unused','alias',{alias:'unused'});
 await fs.writeFile(path.join(dir,'broken.json'),'{');
 const destination = path.join(root,'export.json');
 const live = [row('0',32),row('new',11,'2026-11-25')];
 for (const date of [undefined,today,'2026-11-01']) {
  const options = {scope:date?'day':'all',date,now:0};
  const expected = await buildExport(store,live,options);
  const {count,warnings} = await exportToFile(destination,store,live,options);
  const data = JSON.parse(await fs.readFile(destination,'utf8'));
  assert.deepEqual(data,expected);
  assert.equal(count,date===today ? 1 : date ? 0 : many.length+2);
  assert.deepEqual(warnings,data.warnings);
  if (date===today) {
   assert.equal(data.records[0].dwell,32);
   assert.equal(data.warnings.length,1);
   assert.deepEqual(Object.keys(data.projects),['file:///a']);
  }
 }
});

test('failed late reads and final rename preserve the existing export and clean temporary files', async t => {
 const {store, root} = await fixture(t);
 const output = path.join(root,'report.json');
 await fs.writeFile(output,'prior contents');
 await store.save([row('a',10,yesterday),row('b')]);
 const run = () => exportToFile(output,store,[],{scope:'all'});
 const check = async () => {
  assert.equal(await fs.readFile(output,'utf8'),'prior contents');
  assert.deepEqual((await fs.readdir(root)).sort(),['records','report.json']);
 };
 const read = store.read.bind(store);
 store.read = async date => {
  if (date===today) throw Error('day unavailable');
  return read(date);
 };
 await assert.rejects(run,/day unavailable/);
 await check();
 store.read = read;
 const rename = t.mock.method(fs,'rename',async () => {
  throw Object.assign(Error('disk full'),{code:'ENOSPC'});
 });
 await assert.rejects(run,{code:'ENOSPC'});
 rename.mock.restore();
 await check();
 assert.equal((await run()).count,2);
});

test('export cannot replace the tracker’s own saved history or aliases', async t => {
 const {store, root, dir} = await fixture(t);
 await store.save([row('protected')]);
 await store.patch('p','alias',{alias:'protected'});
 const fields = path.join(root,'project-fields');
 for (const output of [path.join(dir,'current.json'), path.join(fields,(await fs.readdir(fields))[0]), path.join(root,'projects.json')]) {
  await assert.rejects(()=>exportToFile(output,store,[],{scope:'all'}),/不能覆盖/);
 }
 assert.equal((await store.read(today)).rows[0].id,'protected');
 assert.equal((await store.metadata()).p.alias,'protected');
});
