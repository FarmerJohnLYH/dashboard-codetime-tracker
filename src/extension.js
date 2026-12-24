'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {Tracker, day, summarize} = require('./core');
const {Storage, validDay} = require('./storage');
const {buildExport, exportToFile} = require('./export');
const {compactTimeline} = require('./timeline');

const checkpointRows = 512;
// VS Code resolves package.nls against the display language before activation.
let displayName;
let tracker, store, panel, status, timer, ctx, exporting, opening;
let lastFolder;
let savedRevision, writing, requested, saveError, lastError;
let viewDay, followToday, lastRender, renderVersion = 0;
let statusDay, statusTotal, statusWarnings, statusVersion = 0;

function drawStatus() {
  if (!status) return;
  const minutes = Math.floor(statusTotal/60000);
  const text = `$(code) ${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
  const tooltip = ['今天所有项目的前台用时（小时:分钟，含 IDE 内的对话和终端）','点击打开报表 · '+displayName,
    ...statusWarnings,saveError,lastError].filter(Boolean).join('\n');
  if (status.text !== text) status.text = text;
  if (status.tooltip !== tooltip) status.tooltip = tooltip;
}

function report(error) {
  if (!status) return;
  const message = error.message || String(error);
  if (message !== lastError) vscode.window.showErrorMessage(displayName+': '+message);
  lastError = message;
  drawStatus();
}

function target(doc) {
  if (!doc?.uri || !['file','vscode-remote'].includes(doc.uri.scheme)) return null;
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  const uri = doc.uri.toString();
  return {uri, path:doc.uri.fsPath, project:folder ? folder.uri.toString() : uri,
    projectName:folder ? folder.name : path.basename(doc.uri.fsPath)};
}
// A chat, terminal or custom editor may own the active tab while a stale
// text editor is still visible in a split. Never inspect a webview's contents.
function selectedFile() {
  const tab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
  if (!vscode.window.tabGroups || !vscode.TabInputText) return target(vscode.window.activeTextEditor?.document);
  if (!tab) return null;
  const input = tab.input;
  if (input instanceof vscode.TabInputText ||
      (vscode.TabInputNotebook && input instanceof vscode.TabInputNotebook)) return target(input);
  if ((vscode.TabInputTextDiff && input instanceof vscode.TabInputTextDiff) ||
      (vscode.TabInputNotebookDiff && input instanceof vscode.TabInputNotebookDiff)) {
    return target({uri:input.modified}) || target({uri:input.original});
  }
  return null;
}
function currentTarget() {
  if (panel?.active) return null;
  const file = selectedFile();
  const folders = vscode.workspace.workspaceFolders;
  if (file) {
    // Only remember a real workspace root from this window. Loose files
    // still have their own file time, but do not own an unrelated chat.
    if (vscode.window.state.focused && file.project !== file.uri) lastFolder = file.project;
    return file;
  }
  const folder = folders?.length===1 ? folders[0] : folders?.find(f=>f.uri.toString()===lastFolder);
  if (!folder || !['file','vscode-remote'].includes(folder.uri.scheme)) return null;
  return {kind:'project',uri:'',path:'',project:folder.uri.toString(),projectName:folder.name};
}
function change() {
  tracker.set(currentTarget(),vscode.window.state.focused,Date.now());
}
function activity(event,selection=false) {
  if (!vscode.window.state.focused || !tracker.target) return;
  if (event?.textEditor?.document.uri.toString()!==tracker.target.uri) return;
  if (!selection) return tracker.activity(Date.now());
  const kind = vscode.TextEditorSelectionChangeKind;
  if (event.kind===kind.Keyboard) tracker.interaction('keyboardEvents',Date.now());
  if (event.kind===kind.Mouse) tracker.interaction('mouseEvents',Date.now());
}

// A new file per completed batch keeps frequent checkpoints small. Never forget
// a live row until the entire immutable snapshot has been saved successfully.
function rotateIfNeeded() {
  if (savedRevision !== tracker.revision || !tracker.rows.length) return;
  if (tracker.rows.length < checkpointRows && tracker.oldestDay === day(Date.now())) return;
  store = new Storage(store.root);
  tracker.seal();
}
function flush() {
  if (writing) {
    requested = true;
    return writing;
  }
  if (savedRevision === tracker.revision) {
    rotateIfNeeded();
    return;
  }
  writing = (async()=>{
    do {
      requested = false;
      const revision = tracker.revision;
      try {
        await store.save(tracker.rows.map(row=>({...row})));
      } catch (error) {
        const message = error.message || String(error);
        if (saveError !== message) vscode.window.showErrorMessage(displayName+': '+message);
        saveError = message;
        drawStatus();
        return;
      }
      savedRevision = revision;
      if (saveError) {
        saveError = '';
        drawStatus();
      }
      rotateIfNeeded();
    } while (requested && savedRevision !== tracker.revision);
  })().finally(()=>{ writing = null; });
  return writing;
}

// Exclude the on-disk checkpoint of this window. The tracker owns its entire
// current session. Every sealed session is picked up by the next disk read.
function snapshot(date) {
  const source = store;
  return {date, source, result:source.read(date,{excludeSession:true})};
}
function mergeRows(disk,date) {
  const rows = new Map();
  for (const r of disk.rows) rows.set(r.id,r);
  for (const r of tracker.rows) if (r.day===date) rows.set(r.id,r);
  return [...rows.values()];
}
async function refreshStatus(shared) {
  const owner = status, date = day(Date.now()), version = ++statusVersion;
  if (!owner) return;
  if (statusDay!==date) {
    statusDay=date;
    statusTotal=0;
    statusWarnings=[];
    drawStatus();
  }
  try {
    const read = shared?.date===date ? shared : snapshot(date);
    const disk = await read.result;
    if (owner!==status || version!==statusVersion || date!==day(Date.now())) return;
    if (read.source!==store) return refreshStatus();
    if (disk.dwell===undefined) {
      statusTotal = mergeRows(disk,date).reduce((n,r)=>n+r.dwell,0);
    } else {
      statusTotal = disk.dwell;
      for (const r of tracker.rows) if (r.day===date) statusTotal+=r.dwell;
    }
    statusWarnings = disk.warnings;
    lastError = '';
    drawStatus();
  } catch (error) {
    if (owner===status && version===statusVersion) report(error);
  }
}

async function render(shared) {
  const owner = panel;
  if (!owner) return;
  const version = ++renderVersion;
  if (followToday) viewDay = day(Date.now());
  const date = viewDay;
  if (!shared) await flush();
  if (owner!==panel || version!==renderVersion) return;
  const read = shared?.date===date ? shared : snapshot(date);
  const [disk,meta] = await Promise.all([read.result,read.source.metadata({snapshot:true})]);
  if (owner!==panel || version!==renderVersion) return;
  if (read.source!==store) return render();
  const revision = tracker.rows.some(r=>r.day===date) ? tracker.revision : 0;
  // A newly created/revealed webview must always receive its first payload.
  if (shared && lastRender?.date===date && lastRender.disk===disk.revision &&
      lastRender.meta===meta && lastRender.live===revision && lastRender.error===saveError) return;
  const rows = mergeRows(disk,date);
  const warnings = [...disk.warnings];
  if (saveError) warnings.push('记录尚未保存，将自动重试：'+saveError);
  const groups = summarize(rows,meta);
  // No raw history, repeated URI list or time-slot file details in the webview.
  for (const group of groups) {
    delete group.projects;
    group.files = group.files.map(({path,dwell,added,deleted,keyboardEvents,legacyRecords,measuredRecords})=>
      ({path,dwell,added,deleted,keyboardEvents,legacyRecords,measuredRecords}));
  }
  const next = {date,disk:disk.revision,meta,live:revision,error:saveError};
  const sent = await owner.webview.postMessage({type:'data',date,warnings,groups,timeline:compactTimeline(rows,meta)});
  if (sent!==false && version===renderVersion) lastRender=next;
}

async function tick() {
  const owner = status, version = renderVersion;
  if (!owner) return;
  // Some hosts coalesce tab/focus callbacks. Reconcile on every checkpoint.
  // If blur went unreported, its exact time is unknown. Discard that interval.
  if (tracker.focus && !vscode.window.state.focused) tracker.last = null;
  change();
  await flush();
  if (status!==owner) return;
  const read = snapshot(day(Date.now()));
  const update = refreshStatus(read);
  if (panel?.visible && version===renderVersion) await render(read).catch(report);
  await update;
}

async function editMeta(project) {
  const date = viewDay;
  const [disk,meta] = await Promise.all([store.read(date),store.metadata()]);
  if (viewDay!==date) return;
  const group = summarize(mergeRows(disk,date),meta).find(g=>g.projects.includes(project));
  if (!group) return;
  const value = await vscode.window.showInputBox({
    title:'项目重命名', prompt:'为同组项目设置显示名称。同名自动合并，路径和历史记录保留。',
    value:meta[project]?.alias || ''
  });
  if (value===undefined) return;
  for (const id of group.projects) await store.patch(id,'alias',{alias:value.trim()});
  await render();
}

async function writeExport(destination) {
  const options = {scope:'all'};
  if (destination.scheme==='file') return exportToFile(destination.fsPath,store,tracker.rows,options);
  // Virtual file providers accept one complete Uint8Array.
  const payload = await buildExport(store,tracker.rows,options);
  await vscode.workspace.fs.writeFile(destination,Buffer.from(JSON.stringify(payload,null,2)+'\n','utf8'));
  return {count:payload.records.length,warnings:payload.warnings};
}
function exportRaw() {
  if (exporting) return exporting;
  exporting = (async()=>{
    const destination = await vscode.window.showSaveDialog({
      title:'保存统计原始数据', defaultUri:vscode.Uri.file(path.join(os.homedir(),'dashboard-raw-all.json')),
      filters:{JSON:['json']}, saveLabel:'导出'
    });
    if (!destination) return;
    tracker.tick(Date.now());
    await flush();
    const {count,warnings} = await writeExport(destination);
    const message = `已导出 ${count} 条原始记录。`;
    if (warnings.length) await vscode.window.showWarningMessage(message+' 部分记录无法读取，详见 JSON 中的 warnings。原文件已保留。');
    else await vscode.window.showInformationMessage(message);
  })().catch(report).finally(()=>{exporting=null;});
  return exporting;
}

async function message(m) {
  if (!m || typeof m!=='object') return;
  try {
    if (m.type==='ready') await render();
    else if (m.type==='export') await exportRaw();
    else if (m.type==='date' && validDay(m.value)) {
      viewDay=m.value;
      followToday=viewDay===day(Date.now());
      await render();
    } else if (m.type==='edit' && m.field==='alias' && typeof m.project==='string') {
      await editMeta(m.project);
    }
  } catch (error) { report(error); }
}
async function open() {
  if (panel) return panel.reveal();
  if (opening) return opening;
  const current=tracker;
  opening=(async()=>{
    const template=await fs.readFile(path.join(ctx.extensionPath,'media','index.html'),'utf8');
    if (current!==tracker || !status) return;
    const owner=vscode.window.createWebviewPanel('dashboard',displayName,vscode.ViewColumn.Active,
      {enableScripts:true,localResourceRoots:[]});
    panel=owner;
    owner.onDidDispose(()=>{
      if (panel!==owner) return;
      panel=null;
      lastRender=null;
      ++renderVersion;
      change();
    });
    owner.onDidChangeViewState?.(()=>{ if (owner===panel) change(); });
    owner.webview.onDidReceiveMessage(m=>owner===panel && message(m));
    owner.webview.html=template.replaceAll('__NONCE__',randomBytes(16).toString('hex'));
    change();
  })().finally(()=>{opening=null;});
  return opening;
}

function idleInterval() {
  return vscode.workspace.getConfiguration('dashboard').get('idleMinutes',5)*60000;
}
function activate(context) {
  ctx=context;
  const title=context.extension?.packageJSON?.displayName;
  displayName=title && title!=='%displayName%' ? title : require('../package.nls.json').displayName;
  lastFolder=undefined;
  exporting=writing=panel=opening=lastRender=null;
  savedRevision=0;
  requested=false;
  saveError=lastError='';
  statusDay=viewDay=day(Date.now());
  followToday=true;
  store=new Storage(context.globalStorageUri.fsPath);
  tracker=new Tracker(idleInterval());
  statusTotal=0;
  statusWarnings=[];
  status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,1);
  status.name=displayName;
  status.command='dashboard.open';
  drawStatus();
  status.show();
  context.subscriptions.push(status,
    vscode.commands.registerCommand('dashboard.open',()=>open().catch(report)),
    vscode.commands.registerCommand('dashboard.export',exportRaw),
    vscode.window.onDidChangeActiveTextEditor(change),
    vscode.window.onDidChangeWindowState(change),
    vscode.workspace.onDidChangeConfiguration(event=>{
      if (event?.affectsConfiguration && !event.affectsConfiguration('dashboard.idleMinutes')) return;
      tracker.tick(Date.now());
      tracker.idle=idleInterval();
    }),
    vscode.window.onDidChangeTextEditorSelection(e=>activity(e,true)),
    vscode.window.onDidChangeTextEditorVisibleRanges(e=>activity(e)),
    vscode.workspace.onDidSaveTextDocument(doc=>{
      const t=target(doc);
      if (t) tracker.save(t,Date.now());
    }),
    vscode.workspace.onDidChangeTextDocument(e=>{
      if (!e.contentChanges.length) return;
      const t=target(e.document);
      if (t) tracker.edit(t,e.contentChanges,e.reason,Date.now());
    }));
  if (vscode.window.tabGroups?.onDidChangeTabs) context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(change));
  if (vscode.window.tabGroups?.onDidChangeTabGroups) context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabGroups(change));
  if (vscode.workspace.onDidChangeWorkspaceFolders) context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(()=>{
    if (!vscode.workspace.workspaceFolders?.some(f=>f.uri.toString()===lastFolder)) lastFolder=undefined;
    change();
  }));
  change();
  timer=setInterval(tick,10000);
  context.subscriptions.push({dispose:()=>clearInterval(timer)});
  return refreshStatus();
}
async function deactivate() {
  clearInterval(timer);
  ++statusVersion;
  ++renderVersion;
  status=panel=lastRender=null;
  if (!tracker) return;
  tracker.tick(Date.now());
  await flush();
}
module.exports={activate,deactivate};
