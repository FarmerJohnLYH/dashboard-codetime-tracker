'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {validDay, renameWithRetry} = require('./storage');

const units = {
  start: 'unix milliseconds', end: 'unix milliseconds', dwell: 'milliseconds', active: 'milliseconds',
  added: 'UTF-16 code units', deleted: 'UTF-16 code units', linesAdded: 'line breaks', linesDeleted: 'line breaks',
  keyboardEvents: 'VS Code Keyboard selection events', mouseEvents: 'VS Code Mouse selection events',
  changeEvents: 'document change events', saves: 'document save events', undo: 'undo change events', redo: 'redo change events'
};

async function prepareExport(store, liveRows, {scope, date, now = Date.now()}) {
  if (!['day', 'all'].includes(scope) || (scope === 'day' && !validDay(date))) throw Error('Invalid export scope');

  // Capture mutable rows before the first await, including dates not yet on disk.
  const live = new Map();
  for (const row of liveRows) {
    if (scope === 'day' && row.day !== date) continue;
    if (!live.has(row.day)) live.set(row.day, []);
    live.get(row.day).push({...row});
  }
  const dates = scope === 'day' ? [date] : [...new Set([...await store.dates(), ...live.keys()])].sort();
  const header = {schemaVersion: 1, exportedAt: new Date(now).toISOString(), scope: {kind: scope, dates}, units: {...units}};
  const metadata = await store.metadata();
  const projectIds = scope === 'day' ? new Set() : null;
  const warnings = [];

  // IDs are unique within a day only. Date order plus a daily sort is sufficient.
  async function* batches() {
    for (const day of dates) {
      const result = await store.read(day);
      for (const message of result.warnings) warnings.push({date: day, message});
      const records = new Map();
      for (const row of result.rows) records.set(row.id, row);
      for (const row of live.get(day) || []) records.set(row.id, row);
      const batch = [...records.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
      if (projectIds) for (const row of batch) projectIds.add(row.project);
      yield batch;
    }
  }
  function projects() {
    return projectIds ? Object.fromEntries(Object.entries(metadata).filter(([id]) => projectIds.has(id))) : metadata;
  }
  return {header, batches: batches(), projects, warnings};
}

// Virtual file providers accept one Uint8Array. Keep their output identical to local exports.
async function buildExport(store, liveRows, options) {
  const {header, batches, projects, warnings} = await prepareExport(store, liveRows, options);
  const records = [];
  for await (const batch of batches) for (const row of batch) records.push(row);
  return {...header, projects: projects(), records, warnings};
}

async function safeDestination(filePath, root) {
  const dir = await fs.realpath(path.dirname(filePath));
  const file = path.join(dir, path.basename(filePath));
  if (root) {
    const storage = await fs.realpath(root).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return path.resolve(root);
    });
    // Check lexical and resolved paths so a redirected records folder is protected too.
    const internal = (base, target) => ['projects.json', 'project-fields', 'records']
      .includes(path.relative(base, target).split(path.sep)[0].toLowerCase());
    if (internal(root, filePath) || internal(storage, file)) {
      throw Error('不能覆盖 Dashboard 的记录或项目配置，请选择其他位置。');
    }
  }
  try {
    // Renaming onto a symlink would silently replace the link rather than its target.
    if (!(await fs.lstat(file)).isFile()) throw Error('导出目标必须是普通文件。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return file;
}

async function exportToFile(filePath, store, liveRows, options) {
  const {header, batches, projects, warnings} = await prepareExport(store, liveRows, options);
  const file = await safeDestination(filePath, store.root);
  let count = 0;
  async function* chunks() {
    // Write whole records in bounded batches to avoid a syscall per row or a giant JSON string.
    yield JSON.stringify(header, null, 2).slice(0, -2) + ',\n  "records": [';
    let chunk = '';
    for await (const batch of batches) {
      for (const row of batch) {
        chunk += (count ? ',\n    ' : '\n    ') + JSON.stringify(row);
        count++;
        if (chunk.length >= 65536) {
          yield chunk;
          chunk = '';
        }
      }
    }
    if (chunk) yield chunk;
    yield '\n  ],' + JSON.stringify({projects: projects(), warnings}, null, 2).slice(1) + '\n';
  }

  // Keep the old destination intact if a later day fails to read or the disk fills up.
  const tmp = path.join(path.dirname(file), '.dashboard-' + randomUUID() + '.tmp');
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(chunks());
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
  return {count, warnings};
}

module.exports = {buildExport, exportToFile};
