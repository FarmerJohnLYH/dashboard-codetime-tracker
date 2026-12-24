'use strict';
const HALF_HOUR = 30 * 60000;

function addFile(card, row, dwell, active, compact) {
  // A display name may merge several projects, even when their URIs overlap.
  let byUri = card.byProject.get(row.project);
  if (!byUri) card.byProject.set(row.project, byUri = new Map());
  let file = byUri.get(row.uri);
  if (!file) {
    card.fileCount++;
    if (compact) {
      byUri.set(row.uri, true);
      return;
    }
    file = {uri: row.uri, project: row.project, path: row.path, dwell: 0, active: 0};
    byUri.set(row.uri, file);
    card.files.push(file);
  }
  if (!compact) {
    file.dwell += dwell;
    file.active += active;
  }
}

function buildTimeline(rows, meta, compact) {
  const buckets = new Map();
  rows.forEach((row, index) => {
    if (!Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end < row.start ||
        !Number.isFinite(row.dwell) || row.dwell < 0) return;
    const first = new Date(row.start);
    if (!Number.isFinite(first.getTime())) return;
    // Subtract elapsed minutes to distinguish both occurrences of a repeated hour.
    let slot = row.start - (first.getMinutes() % 30) * 60000 - first.getSeconds() * 1000 - first.getMilliseconds();
    const end = Math.min(row.end, first.setHours(24, 0, 0, 0));
    const alias = meta[row.project]?.alias;
    const name = (typeof alias === 'string' && alias.trim()) || row.projectName || row.project || '未命名项目';

    do {
      let projects = buckets.get(slot);
      if (!projects) buckets.set(slot, projects = new Map());
      const segmentStart = Math.max(row.start, slot);
      const segmentEnd = Math.min(end, slot + HALF_HOUR);
      // Allocate cumulative timing in proportion to overlap, preserving zero-time edits.
      const fraction = end === row.start ? 1 : (segmentEnd - segmentStart) / (end - row.start);
      const dwell = row.dwell * fraction;
      const active = (row.active || 0) * fraction;
      let card = projects.get(name);
      if (!card) {
        card = {
          name, start: segmentStart, end: segmentEnd, dwell: 0, active: 0,
          fileCount: 0, byProject: new Map()
        };
        if (!compact) {
          card.files = [];
          card.indices = [];
        }
        projects.set(name, card);
      }
      card.start = Math.min(card.start, segmentStart);
      card.end = Math.max(card.end, segmentEnd);
      card.dwell += dwell;
      card.active += active;
      if (!compact) card.indices.push(index);
      if (row.kind !== 'project') addFile(card, row, dwell, active, compact);
      slot += HALF_HOUR;
    } while (slot < end);
  });

  let visible = 0;
  const result = [];
  for (const start of [...buckets.keys()].sort((a, b) => a - b)) {
    // Fill gaps within the same local day only. Empty days stay empty.
    const previous = result.at(-1)?.start;
    if (start - previous > HALF_HOUR && new Date(previous).toDateString() === new Date(start).toDateString()) {
      for (let slot = previous + HALF_HOUR; slot < start; slot += HALF_HOUR) {
        result.push({start: slot, items: [], idle: HALF_HOUR});
      }
    }

    const cards = [...buckets.get(start).values()].sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
    const items = cards.map(({name, start, end, dwell, active, fileCount, files, indices}) => compact
      ? {name, dwell, active, fileCount}
      : {name, start, end, dwell, active, files, indices});
    visible += items.length;
    const remainder = HALF_HOUR - items.reduce((total, project) => total + project.dwell, 0);
    // Suppress floating-point residue only; retain even a single millisecond.
    result.push({start, items, idle: remainder > 1e-7 ? remainder : 0});
  }
  return {visible, buckets: result};
}

function timeline(rows, meta = {}) {
  return buildTimeline(rows, meta, false);
}

// The webview needs only the number of distinct files, never raw paths or indices.
function compactTimeline(rows, meta = {}) {
  return buildTimeline(rows, meta, true);
}

module.exports = {timeline, compactTimeline};
