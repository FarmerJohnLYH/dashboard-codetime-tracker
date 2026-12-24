'use strict';
// Usage: node scripts/benchmark.cjs [path/to/older/checkout]
const assert = require('node:assert/strict');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {summarize} = require('../src/core');
const {timeline, compactTimeline} = require('../src/timeline');

const base = new Date(2026, 10, 24, 9).getTime();
const fileCount = 5000;
const rows = Array.from({length: 2 * fileCount}, (_, i) => {
  const file = '/work/src/' + i % fileCount + '.js';
  const start = base + i * 100;
  return {
    id: String(i), project: 'file:///work', projectName: 'work', uri: 'file://' + file,
    path: file, start, end: start + 100, dwell: 100, active: 50, metricsVersion: 2,
    added: 3, deleted: 1, linesAdded: 1, linesDeleted: 0, changeEvents: 1,
    keyboardEvents: 1, mouseEvents: 0, undo: 0, redo: 0, saves: 1
  };
});

const checks = {summarize, timeline, compactTimeline};
const baseline = process.argv[2];
if (baseline) {
  const src = path.resolve(baseline, 'src');
  checks.oldSummary = require(path.join(src, 'core')).summarize;
  checks.oldTimeline = require(path.join(src, 'timeline')).timeline;
}

const rounds = 7;
console.log(`Node ${process.version}, ${process.platform}/${process.arch}, ${Intl.DateTimeFormat().resolvedOptions().timeZone}`);
console.log(`${rows.length} rows, ${fileCount} files, 1 project, 1 slot, 2 warmups, ${rounds} timed calls per function`);
const benchmarks = Object.entries(checks).map(([name, fn]) => {
  const jsonBytes = Buffer.byteLength(JSON.stringify(fn(rows)));
  fn(rows);
  return {name, fn, jsonBytes, times: []};
});
// Interleave versions to reduce the influence of changing machine load.
for (let i = 0; i < rounds; i++) {
  for (const {fn, times} of benchmarks) {
    const start = performance.now();
    fn(rows);
    times.push(performance.now() - start);
  }
}
const measurements = benchmarks.map(({name, jsonBytes, times}) => {
  const median = times.sort((a, b) => a - b)[Math.floor(rounds / 2)];
  return {name, medianMs: +median.toFixed(3), jsonBytes};
});
if (baseline) {
  assert.deepEqual(summarize(rows), checks.oldSummary(rows));
  assert.deepEqual(timeline(rows), checks.oldTimeline(rows));
}
console.table(measurements);
