'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Tracker, summarize, count} = require('../src/core');
const {timeline, compactTimeline} = require('../src/timeline');

const base = new Date(2026, 10, 24, 9).getTime();
const file = id => ({
  uri: 'file:///work/' + id, path: '/work/' + id,
  project: 'file:///work', projectName: 'work'
});
const change = text => ({text, rangeLength: 2, range: {start: {line: 5}, end: {line: 6}}});

test('large pastes and multi-cursor edits retain UTF-16 and line-break semantics', () => {
  const changes = [change('😀\r\n'.repeat(50000)), change('a\n\nb'), change('')];
  assert.deepEqual(count(changes), {added: 200004, deleted: 6, linesAdded: 50002, linesDeleted: 3});
});

test('persisted revisions advance for changes but stay stable during idle background ticks', () => {
  const tracker = new Tracker();
  const target = file(0);
  tracker.set(target, false, base);
  tracker.tick(base + 1000);
  tracker.edit(target, [], undefined, base + 1000);
  assert.equal(tracker.revision, 0);
  tracker.edit(target, [change('a')], undefined, base + 1000);
  const edited = tracker.revision;
  assert(edited > 0);
  tracker.tick(base + 2000);
  tracker.interaction('keyboardEvents', base + 2000);
  assert.equal(tracker.revision, edited);
  tracker.save(target, base + 2000);
  const saved = tracker.revision;
  assert(saved > edited);
  tracker.set(target, true, base + 2000);
  tracker.tick(base + 3000);
  const billed = tracker.revision;
  assert(billed > saved);
  tracker.interaction('mouseEvents', base + 3000);
  assert(tracker.revision > billed);
});

test('sealing a saved batch releases active and indexed rows without restarting the idle clock', () => {
  const tracker = new Tracker(1500);
  const a = file(1), b = file(2);
  tracker.set(a, true, base);
  tracker.save(b, base + 1000);
  const previous = tracker.rows;
  const snapshot = structuredClone(previous);
  tracker.seal();
  assert.equal(tracker.rows.length, 0);
  tracker.save(b, base + 2000);
  assert.deepEqual(previous, snapshot);
  assert.equal(tracker.rows.length, 2);
  const [current, background] = tracker.rows;
  assert.equal(current.start, base + 1000);
  assert.equal(current.dwell, 1000);
  assert.equal(current.active, 500);
  assert.equal(background.saves, 1);
  assert.equal(background.dwell, 0);
  assert(!tracker.rows.some(row => previous.some(old => old.id === row.id)));
});

test('background lookups retain instant edits, respect minute boundaries and stay isolated by project', () => {
  const tracker = new Tracker();
  const a = file(1);
  tracker.set(a, true, base);
  tracker.edit(a, [change('a')], undefined, base);
  tracker.set(null, true, base);
  tracker.save(a, base + 59000);
  tracker.save(a, base + 60000);
  tracker.save({...a, project: 'file:///other'}, base + 60001);
  assert.deepEqual(tracker.rows.map(row => [row.changeEvents, row.saves, row.dwell]),
    [[1, 1, 0], [0, 1, 0], [0, 1, 0]]);
});

test('large background batches coalesce per URI, preserving first-seen order and changed file counts', () => {
  const tracker = new Tracker();
  const size = 5000;
  for (let i = 0; i < size; i++) tracker.save(file(i), base + i);
  for (let i = size - 1; i >= 0; i--) tracker.edit(file(i), [change('x')], undefined, base + size * 2 - i);
  assert.equal(tracker.rows.length, size);
  const [group] = summarize(tracker.rows);
  assert.equal(group.changedFiles, size);
  assert.equal(group.files.length, size);
  assert.equal(group.saves, size);
  assert.equal(group.changeEvents, size);
  assert.equal(group.files[0].uri, file(0).uri);
  assert.equal(group.files.at(-1).uri, file(size - 1).uri);
  assert(group.files.every(f => f.saves === 1 && f.added === 1 && f.dwell === 0));
  const compact = compactTimeline(tracker.rows);
  assert.equal(compact.visible, 1);
  assert.equal(compact.buckets[0].items[0].fileCount, size);
});

test('compact cards match full timeline ordering, distinct file identities, overlap and idle gaps', () => {
  const row = {...file(1), start: base, end: base + 40 * 60000, dwell: 2000, active: 800};
  const instant = {...row, start: base + 2 * 3600000, end: base + 2 * 3600000, dwell: 0, active: 0};
  const rows = [instant, row, {...row}, {...row, project: 'remote'}, {...row, projectName: 'alpha'}];
  const meta = {remote: {alias: ' work '}};
  const full = timeline(rows, meta);
  const compact = compactTimeline(rows, meta);
  assert.deepEqual(compact, {
    visible: full.visible,
    buckets: full.buckets.map(({start, idle, items}) => ({
      start, idle, items: items.map(({name, dwell, active, files}) => ({name, dwell, active, fileCount: files.length}))
    }))
  });
  assert.deepEqual(compact.buckets[0].items.map(item => item.fileCount), [1, 2]);
  assert.deepEqual(compactTimeline([]), {visible: 0, buckets: []});
});
