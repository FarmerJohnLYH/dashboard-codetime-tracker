'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {Tracker, summarize} = require('../src/core');
const {compactTimeline, timeline} = require('../src/timeline');
const {Storage, validRow} = require('../src/storage');
const {buildExport, exportToFile} = require('../src/export');

const base = new Date(2026,10,24,9).getTime();
const project = {kind:'project', uri:'', path:'', project:'vscode-remote://ssh-remote+dev/work', projectName:'work'};
const file = {project:project.project, projectName:'work', uri:project.project+'/a.c', path:'/work/a.c'};
const change = {text:'abc', rangeLength:0, range:{start:{line:0},end:{line:0}}};
const legacy = {
  ...file, id:'old', day:'2026-11-24', start:base, end:base+1000, dwell:1000, active:500,
  added:1, deleted:0, linesAdded:0, linesDeleted:0, undo:0, redo:0
};

async function storage(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dashboard-project-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return new Storage(root,'session');
}

test('file to project to file charges one foreground interval and never invents editor events', () => {
  const tracker = new Tracker();
  tracker.set(file,true,base);
  tracker.interaction('keyboardEvents',base+500);
  tracker.set(project,true,base+1000);
  tracker.set({...project},true,base+1100);
  tracker.interaction('keyboardEvents',base+1200);
  tracker.interaction('mouseEvents',base+1300);
  tracker.activity(base+1400);
  tracker.edit(project,[change],1,base+1500);
  tracker.save(project,base+1600);
  tracker.set(file,true,base+4000);
  tracker.tick(base+5000);
  assert.deepEqual(tracker.rows.map(r=>r.dwell),[1000,3000,1000]);
  const [group] = summarize(tracker.rows);
  assert.equal(group.dwell,5000);
  assert.equal(group.projectDwell,3000);
  assert.equal(group.active,2000);
  assert.equal(group.keyboardEvents,1);
  assert.equal(group.mouseEvents,0);
  assert.equal(group.measuredRecords,2);
  assert.equal(group.files.length,1);
  assert.equal(group.files[0].dwell,2000);
  assert.equal(group.changedFiles,0);
  assert(validRow(tracker.rows[1],legacy.day));
});

test('agent edits and saves are measured only on real background files', () => {
  const tracker = new Tracker();
  tracker.set(project,true,base);
  tracker.edit(file,[change],undefined,base+1000);
  tracker.save(file,base+1010);
  tracker.tick(base+3000);
  assert.equal(tracker.rows.length,2);
  const [group] = summarize(tracker.rows);
  assert.equal(group.dwell,3000);
  assert.equal(group.projectDwell,3000);
  assert.equal(group.files.length,1);
  assert.equal(group.changedFiles,1);
  assert.equal(group.files[0].dwell,0);
  assert.equal(group.files[0].added,3);
  assert.equal(group.files[0].saves,1);
  assert.equal(group.active,0);
  assert.equal(group.keyboardEvents,0);
  assert.equal(compactTimeline(tracker.rows).buckets[0].items[0].fileCount,1);
});

test('project-only half hours subtract idle time without file placeholders', () => {
  const tracker = new Tracker();
  tracker.set(project,true,base-10000);
  tracker.tick(base+20000);
  const [group] = summarize(tracker.rows);
  assert.equal(group.measuredRecords,0);
  assert.equal(group.legacyRecords,0);
  assert.deepEqual(group.files,[]);
  assert.equal(group.changedFiles,0);
  const full = timeline(tracker.rows), compact = compactTimeline(tracker.rows);
  assert.equal(full.visible,2);
  for (const [index, bucket] of compact.buckets.entries()) {
    const dwell = index===0 ? 10000 : 20000;
    assert.deepEqual(bucket.items,[{name:'work',dwell,active:0,fileCount:0}]);
    assert.equal(bucket.idle,1800000-dwell);
    assert.deepEqual(full.buckets[index].items[0].files,[]);
    assert.deepEqual(full.buckets[index].items[0].indices,[0]);
  }
});

test('switching projects with the same empty URI preserves identity, aliases and legacy coverage', () => {
  const tracker = new Tracker();
  const second = {...project,project:'file:///work',projectName:'other'};
  tracker.set(project,true,base+1000);
  tracker.set(second,true,base+2000);
  tracker.tick(base+4000);
  assert.deepEqual(tracker.rows.map(r=>r.project),[project.project,second.project]);
  assert.equal(summarize([legacy])[0].projectDwell,undefined);
  const rows = [legacy,...tracker.rows], meta = {[second.project]:{alias:'work'}};
  const [group] = summarize(rows,meta);
  assert.deepEqual(group.projects,[project.project,second.project]);
  assert.equal(group.projectDwell,3000);
  assert.equal(group.dwell,4000);
  assert.equal(group.active,500);
  assert.equal(group.measuredRecords,0);
  assert.equal(group.legacyRecords,1);
  assert.deepEqual(compactTimeline(rows,meta).buckets[0].items,[{name:'work',dwell:4000,active:500,fileCount:1}]);
});

test('project time splits at local midnight and ignores blur, duplicate ticks, suspend and backwards gaps', () => {
  const tracker = new Tracker();
  const midnight = new Date(2026,10,25).getTime();
  tracker.set(project,true,midnight-321);
  tracker.tick(midnight+5234);
  tracker.tick(midnight+5234);
  tracker.set(project,false,midnight+6000);
  tracker.set(project,true,midnight+8000);
  tracker.tick(midnight+10000);
  tracker.tick(midnight+50000);
  tracker.tick(midnight+51000);
  tracker.tick(midnight+50000);
  tracker.tick(midnight+50123);
  assert.deepEqual(tracker.rows.map(r=>r.dwell),[321,6000,2000,1000,123]);
  assert.equal(tracker.rows[0].day,'2026-11-24');
  assert(tracker.rows.slice(1).every(r=>r.day==='2026-11-25'));
  assert(tracker.rows.every(r=>r.active===0 && r.end-r.start===r.dwell && validRow(r,r.day)));
  tracker.seal();
  tracker.tick(midnight+51000);
  assert.equal(tracker.rows[0].dwell,877);
  assert.equal(tracker.rows[0].kind,'project');
});

test('disk, snapshots and both exports preserve non-file rows and legacy data without duplicates', async t => {
  const store = await storage(t), tracker = new Tracker();
  tracker.set(project,true,base+1000);
  tracker.tick(base+2000);
  await store.save([legacy,...tracker.rows]);
  const disk = await new Storage(store.root).read(legacy.day,{snapshot:true});
  assert.equal(disk.dwell,2000);
  assert.deepEqual(disk.rows,[legacy,...tracker.rows]);
  tracker.tick(base+4000);
  const options = {scope:'all',now:0};
  const buffered = await buildExport(store,tracker.rows,options);
  const output = path.join(store.root,'report.json');
  await exportToFile(output,store,tracker.rows,options);
  assert.deepEqual(JSON.parse(await fs.readFile(output,'utf8')),buffered);
  assert.deepEqual(buffered.records,[legacy,...tracker.rows]);
  assert.equal(buffered.records[0].keyboardEvents,undefined);
  assert.equal(buffered.records[1].dwell,3000);
});

test('invalid project metrics cannot overwrite good data or hide valid rows in a damaged batch', async t => {
  const store = await storage(t), tracker = new Tracker();
  tracker.set(project,true,base);
  tracker.tick(base+1000);
  const [row] = tracker.rows;
  await store.save([legacy,row]);
  for (const invalid of [{active:1},{added:1},{keyboardEvents:1},{uri:file.uri},{path:file.path},{project:''}]) {
    assert.equal(validRow({...row,...invalid},legacy.day),false);
  }
  const broken = {...row,id:'invalid',saves:1};
  await assert.rejects(store.save([broken]),/Invalid tracking record/);
  assert.deepEqual((await store.read(legacy.day)).rows,[legacy,row]);
  const filePath = path.join(store.root,'records',legacy.day,'session.json');
  const original = JSON.stringify([legacy,broken,row]);
  await fs.writeFile(filePath,original);
  const disk = await store.read(legacy.day,{snapshot:true});
  assert.equal(disk.warnings.length,1);
  assert.deepEqual(disk.rows,[legacy,row]);
  assert.equal(await fs.readFile(filePath,'utf8'),original);
});
