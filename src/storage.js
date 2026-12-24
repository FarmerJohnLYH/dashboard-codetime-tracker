'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { eventCounters } = require('./core');

const retryDelays = [25, 50, 100, 200, 400, 800];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const counters = ['dwell','active','added','deleted','linesAdded','linesDeleted','undo','redo'];
const projectZeroCounters = [...counters, ...eventCounters].filter(k => k !== 'dwell');
const recordWarning = '部分记录无法读取，原文件已保留。';
const badMetadata = '项目配置损坏，已保留原文件';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validDay(value) {
 if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
 const d = new Date(value + 'T12:00:00Z');
 return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value;
}

function validRow(r, date) {
 return r && typeof r.id === 'string' && r.day === date &&
  ['uri','path','project','projectName'].every(k => typeof r[k] === 'string') &&
  Number.isFinite(r.start) && Number.isFinite(r.end) && r.end >= r.start &&
  (r.kind !== 'project' || (r.uri === '' && r.path === '' && r.project.length > 0 &&
    r.metricsVersion === 2 && projectZeroCounters.every(k => r[k] === 0))) &&
  counters.every(k => Number.isFinite(r[k]) && r[k] >= 0) && r.active <= r.dwell &&
  (r.metricsVersion === undefined || r.metricsVersion === 2) &&
  eventCounters.every(k => (r.metricsVersion === undefined && r[k] === undefined) ||
                           (Number.isSafeInteger(r[k]) && r[k] >= 0));
}

async function renameWithRetry(from, to, io=fs, sleep=wait) {
 // An antivirus or indexer may briefly lock a Windows destination. Never
 // unlink/truncate it: exhausted retries must retain the last checkpoint.
 for (let attempt=0; ; attempt++) {
  try { return await io.rename(from, to); }
  catch (error) {
   if (!['EPERM','EACCES','EBUSY'].includes(error.code) || attempt >= retryDelays.length) throw error;
   await sleep(retryDelays[attempt]);
  }
 }
}

// Keep at most today's data, the viewed day and metadata. Bound the retained
// input bytes and file count as well. Oversized snapshots are still returned.
const maxSnapshots = 3, maxBytes = 16 * 1024 * 1024, maxFiles = 4096;
const missing = { bytes: 0 };
const unreadable = { bytes: 0, warning: true };

async function loadPart(io, file, cached, previous, parse) {
 try {
  let signature;
  if (cached && io.stat) {
   const stat = await io.stat(file, { bigint: true });
   // Directory timestamps alone miss in-place edits. Include file identity
   // for atomic replacements where the length and mtime are unchanged.
   const time = stat.mtimeNs ?? stat.mtimeMs;
   if (time !== undefined) {
    signature = [stat.dev, stat.ino, stat.size, time, stat.ctimeNs ?? stat.ctimeMs].join('/');
    if (signature === previous?.signature) return previous;
   }
  }
  const text = await io.readFile(file, 'utf8');
  return { signature, bytes: cached ? Buffer.byteLength(text) : 0, value: parse(JSON.parse(text), file) };
 } catch (error) {
  // Removed between readdir and readFile, or no legacy projects.json.
  if (error.code === 'ENOENT') return missing;
  throw error;
 }
}

function validateProject(value) {
 if (!isObject(value) || (value.alias != null && typeof value.alias !== 'string')) throw Error(badMetadata);
}

class Storage {
 constructor(root, session=randomUUID(), io=fs, sleep=wait) {
  this.root=root;
  this.session=session;
  this.io=io;
  this.sleep=sleep;
  this.pending=new Map();
  this.cache=new Map();
  this.revision=0;
 }

 atomic(file, value) {
  // Serialize snapshots for the same destination, even when called outside flush.
  const payload=JSON.stringify(value);
  const previous=this.pending.get(file) || Promise.resolve();
  const next=previous.catch(()=>{}).then(()=>this.writeAtomic(file,payload));
  this.pending.set(file,next);
  return next.finally(()=>{if(this.pending.get(file)===next)this.pending.delete(file);});
 }

 async writeAtomic(file, payload) {
  await this.io.mkdir(path.dirname(file), {recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try {
   await this.io.writeFile(tmp, payload, 'utf8');
   await renameWithRetry(tmp, file, this.io, this.sleep);
  } catch (error) {
   await this.io.unlink(tmp).catch(()=>{});
   throw error;
  }
 }

 async save(rows) {
  const groups = new Map();
  for (const r of rows) {
   if (!groups.has(r.day)) {
    if (!validDay(r.day)) throw Error('Invalid tracking record');
    groups.set(r.day, []);
   }
   if (!validRow(r, r.day)) throw Error('Invalid tracking record');
   groups.get(r.day).push(r);
  }
  for (const [date, items] of groups) {
   await this.atomic(path.join(this.root,'records',date,this.session+'.json'), items);
  }
 }

 async list(dir) {
  try { return await this.io.readdir(dir); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
 }

 async dates() {
  return (await this.list(path.join(this.root,'records'))).filter(validDay).sort();
 }

 // Snapshot callers treat the returned values as read-only. A normal read,
 // including a full-history export, always bypasses this cache entirely.
 async collect(key, paths, parse, combine, allowUnreadable=false) {
  const previous = key && this.cache.get(key);
  const parts = new Map();
  let unchanged = previous && previous.parts.size === paths.length;
  let bytes = 0;
  // Bound simultaneous reads while preserving deterministic file order.
  for (let i=0; i<paths.length; i+=4) {
   const batch = paths.slice(i,i+4);
   const loaded = await Promise.all(batch.map(async file => {
    try { return await loadPart(this.io, file, !!key, previous?.parts.get(file), parse); }
    catch (error) {
     if (!allowUnreadable) throw error;
     return unreadable; // no signature: retry transient read errors next time
    }
   }));
   for (let j=0; j<batch.length; j++) {
    const file = batch[j], part = loaded[j];
    if (part !== previous?.parts.get(file)) unchanged = false;
    bytes += part.bytes;
    parts.set(file, part);
   }
  }
  const result = unchanged ? previous.result : combine(parts.values());
  if (key) {
   this.cache.delete(key);
   if (bytes <= maxBytes && paths.length <= maxFiles) {
    this.cache.set(key, { parts, result });
    if (this.cache.size > maxSnapshots) this.cache.delete(this.cache.keys().next().value);
   }
  }
  return result;
 }

 async read(date, {snapshot=false, excludeSession=false}={}) {
  if (!validDay(date)) throw Error('Invalid date');
  const dir = path.join(this.root,'records',date);
  const skip = excludeSession ? this.session+'.json' : '';
  const paths = (await this.list(dir)).filter(n=>n.endsWith('.json') && n!==skip).sort().map(n=>path.join(dir,n));
  const key = snapshot || excludeSession ? date+'/'+skip : null;
  return this.collect(key, paths, data => {
   if (!Array.isArray(data)) throw Error('Invalid records');
   // A damaged entry must not hide other file or project records in the batch.
   const invalid = data.some(r => !validRow(r,date));
   return {rows:invalid ? data.filter(r => validRow(r,date)) : data, invalid};
  }, parts => {
   const rows=[], warnings=[];
   const latest = key && new Map();
   for (const part of parts) {
    if ((part.warning || part.value?.invalid) && !warnings.length) warnings.push(recordWarning);
    if (!part.value) continue;
    // Avoid spreading large arrays into a function call (V8 argument limit).
    for (const row of part.value.rows) {
     if (latest) latest.set(row.id, row);
     else rows.push(row);
    }
   }
   if (!latest) return {rows, warnings};
   let dwell = 0;
   for (const row of latest.values()) {
    rows.push(row);
    dwell += row.dwell;
   }
   return {rows, warnings, revision:++this.revision, dwell};
  }, true);
 }

 async metadata({snapshot=false}={}) {
  const legacy = path.join(this.root,'projects.json');
  const dir = path.join(this.root,'project-fields');
  const fields = (await this.list(dir)).filter(n=>n.endsWith('.json')).sort().map(n=>path.join(dir,n));
  return this.collect(snapshot ? 'metadata' : null, [legacy,...fields], (data,file) => {
   if (!isObject(data)) throw Error(badMetadata);
   if (file === legacy) {
    for (const project of Object.values(data)) validateProject(project);
   } else {
    if (typeof data.project !== 'string' || !['alias','task'].includes(data.field)) throw Error(badMetadata);
    validateProject(data.value);
    if (data.field === 'alias' && typeof data.value.alias !== 'string') throw Error(badMetadata);
   }
   return data;
  }, parts => {
   const projects = new Map(Object.entries(parts.next().value.value || {}));
   for (const {value:field} of parts) {
    if (field) projects.set(field.project, {...projects.get(field.project), ...field.value});
   }
   return Object.fromEntries(projects);
  });
 }

 async patch(project, field, value) {
  // Separate fields avoid unrelated project/alias/task writes overwriting one another.
  if (typeof project !== 'string' || !['alias','task'].includes(field)) throw Error('Invalid project field');
  validateProject(value);
  if (field === 'alias' && typeof value.alias !== 'string') throw Error(badMetadata);
  const id=createHash('sha256').update(project).digest('hex');
  await this.atomic(path.join(this.root,'project-fields',id+'.'+field+'.json'), {project,field,value});
 }
}
module.exports={Storage,validDay,validRow,renameWithRetry};
