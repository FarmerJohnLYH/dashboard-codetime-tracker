'use strict';
const {randomUUID} = require('node:crypto');

function day(t) {
  const date = new Date(t);
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const eventCounters = ['changeEvents', 'keyboardEvents', 'mouseEvents', 'saves'];
const totals = ['dwell', 'active', 'added', 'deleted', 'linesAdded', 'linesDeleted', 'undo', 'redo', ...eventCounters];
const zero = Object.fromEntries(totals.map(key => [key, 0]));

function addChanges(result, changes) {
  for (const {text, rangeLength, range} of changes) {
    result.added += text.length;
    result.deleted += rangeLength;
    result.linesDeleted += range.end.line - range.start.line;
    // A pasted file can contain millions of newlines. Never allocate match arrays.
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) result.linesAdded++;
  }
  return result;
}

function count(changes) {
  return addChanges({added: 0, deleted: 0, linesAdded: 0, linesDeleted: 0}, changes);
}

class Tracker {
  constructor(idle = 300000) {
    this.idle = idle;
    this.rows = [];
    this.current = null;
    this.last = null;
    this.activeAt = 0;
    this.focus = false;
    this.revision = 0;
    this.background = new Map();
    this.oldestDay = null;
  }

  set(target, focus, t) {
    this.tick(t);
    if (this.focus === focus && this.target?.kind === target?.kind && this.target?.uri === target?.uri &&
        this.target?.project === target?.project && this.target?.projectName === target?.projectName) return;
    this.closeCurrent();
    this.target = target;
    this.focus = focus;
    this.activeAt = t;
  }

  activity(t) {
    this.tick(t);
    if (this.focus && this.target?.kind !== 'project') this.activeAt = t;
  }

  // Match the most recent zero-dwell record per file and minute, including
  // a foreground edit followed immediately by a switch to another editor.
  indexBackground(row) {
    const minute = Math.floor(row.start / 60000);
    let files = this.background.get(minute);
    if (!files) this.background.set(minute, files = new Map());
    files.set(row.uri, row);
  }

  closeCurrent() {
    if (this.current?.dwell === 0) this.indexBackground(this.current);
    this.current = null;
  }

  // The host only seals a batch after all rows reached disk. Preserve focus,
  // last tick and idle deadline so the next batch starts at the same instant.
  seal() {
    this.rows = [];
    this.current = null;
    this.background.clear();
    this.oldestDay = null;
  }

  // Cache local boundaries on the hot edit path. Offset changes (including a
  // timezone switch) and clock regressions invalidate the cached interval.
  localDay(t) {
    const d = new Date(t);
    const offset = d.getTimezoneOffset();
    const cached = this.calendar;
    if (cached && t >= cached.start && t < cached.end && offset === cached.offset) return cached;
    const date = day(t);
    const start = d.setHours(0, 0, 0, 0);
    const end = d.setHours(24, 0, 0, 0);
    this.calendar = {date, start, end, offset};
    return this.calendar;
  }

  row(t, target = this.target, calendar = this.localDay(t)) {
    if (!target) return null;
    const foreground = target === this.target;
    if (foreground) {
      if (this.current?.day === calendar.date) return this.current;
      this.closeCurrent();
    } else {
      const existing = this.background.get(Math.floor(t / 60000))?.get(target.uri);
      if (existing && existing.day === calendar.date && existing.project === target.project) return existing;
    }
    const row = {
      id: randomUUID(), day: calendar.date, ...target,
      start: t, end: t, metricsVersion: 2, ...zero
    };
    this.rows.push(row);
    if (!this.oldestDay || row.day < this.oldestDay) this.oldestDay = row.day;
    if (foreground) this.current = row;
    else this.indexBackground(row);
    this.revision++;
    return row;
  }

  tick(t) {
    const from = this.last;
    this.last = t;
    if (from === null || t === from) return;
    if (t < from) {
      this.closeCurrent();
      this.activeAt = t;
      return;
    }
    if (!this.focus || !this.target) return;
    if (t - from > 30000) {
      this.closeCurrent();
      return; // Sleep / stalled host is never billed.
    }
    for (let cursor = from; cursor < t;) {
      const calendar = this.localDay(cursor);
      const end = Math.min(t, calendar.end);
      const row = this.row(cursor, this.target, calendar);
      row.dwell += end - cursor;
      // Project focus has a duration but supplies no editor interaction signal.
      if (row.kind !== 'project') row.active += Math.max(0, Math.min(end, this.activeAt + this.idle) - cursor);
      row.end = end;
      this.revision++;
      cursor = end;
    }
  }

  edit(target, changes, reason, t) {
    this.tick(t);
    if (!changes.length || !target || target.kind === 'project') return;
    const row = this.row(t, this.target && target.uri === this.target.uri ? this.target : target);
    row.end = Math.max(row.end, t);
    addChanges(row, changes);
    row.changeEvents++;
    if (reason === 1) row.undo++;
    if (reason === 2) row.redo++;
    this.revision++;
  }

  // Document changes can come from Git, formatters or extensions. Only editor
  // interaction extends activity; a content delta is never a keyboard event.
  interaction(kind, t) {
    if (!this.focus || !this.target) return;
    this.activity(t);
    if (this.target.kind === 'project' || (kind !== 'keyboardEvents' && kind !== 'mouseEvents')) return;
    const row = this.row(t);
    row.end = Math.max(row.end, t);
    row[kind]++;
    this.revision++;
  }

  save(target, t) {
    this.tick(t);
    if (!target || target.kind === 'project') return;
    const row = this.row(t, this.target && target.uri === this.target.uri ? this.target : target);
    row.end = Math.max(row.end, t);
    row.saves++;
    this.revision++;
  }
}

function addCounters(result, row) {
  for (const key of totals) result[key] += row[key] || 0;
  result[row.metricsVersion === 2 ? 'measuredRecords' : 'legacyRecords']++;
}

function summarize(rows, meta = {}) {
  const groups = new Map();
  for (const row of rows) {
    const alias = meta[row.project]?.alias;
    const name = (typeof alias === 'string' && alias.trim()) || row.projectName;
    let group = groups.get(name);
    if (!group) {
      group = {
        project: row.project, projects: new Set(), name,
        ...zero, measuredRecords: 0, legacyRecords: 0, files: new Map()
      };
      groups.set(name, group);
    }
    group.projects.add(row.project);
    if (row.kind === 'project') {
      // Time-only rows must not count as files or change legacy metric coverage.
      group.projectDwell = (group.projectDwell || 0) + row.dwell;
      group.dwell += row.dwell;
      continue;
    }
    addCounters(group, row);
    let file = group.files.get(row.uri);
    if (!file) {
      file = {
        uri: row.uri, path: row.path, project: row.project,
        ...zero, measuredRecords: 0, legacyRecords: 0
      };
      group.files.set(row.uri, file);
    }
    addCounters(file, row);
  }

  // Map and Set preserve the original display order without a scan per record.
  for (const group of groups.values()) {
    group.projects = [...group.projects];
    group.files = [...group.files.values()];
    group.changedFiles = 0;
    for (const file of group.files) {
      if (file.changeEvents || file.added || file.deleted) group.changedFiles++;
    }
  }
  return [...groups.values()];
}

module.exports = {Tracker, day, count, summarize, eventCounters};
