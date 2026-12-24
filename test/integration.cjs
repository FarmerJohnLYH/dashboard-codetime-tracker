'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {Storage} = require('../src/storage');

const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const focused = () => vscode.window.state.focused && vscode.window.state.active !== false;
const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
async function until(predicate, label) {
  const limit = Date.now()+18000;
  while (Date.now()<limit) {
    if (await predicate()) return;
    await pause(150);
  }
  throw Error('Timed out waiting for '+label);
}

// Test only the isolated single-folder workspace prepared by scripts/test-host.cjs.
exports.run = async () => {
  const sandbox = process.env.DASHBOARD_TEST_SANDBOX;
  assert(sandbox && path.basename(sandbox).startsWith('dash-host-'),'Run npm run test:host');
  const output = path.join(sandbox,'integration-result.json');
  const checks = [], intervals = [], disposables = [];
  const report = {passed:false,complete:false,vscode:vscode.version,checks,intervals};
  try {
    const folders = vscode.workspace.workspaceFolders;
    assert.equal(folders?.length,1);
    const folder = folders[0];
    assert.equal(await fs.realpath(folder.uri.fsPath),await fs.realpath(path.join(sandbox,'workspace')));
    const manifest = require('../package.json');
    const ext = vscode.extensions.getExtension(manifest.publisher+'.'+manifest.name);
    assert(ext,'Expected the development extension');
    assert.equal(await fs.realpath(ext.extensionPath),await fs.realpath(path.resolve(__dirname,'..')));
    await ext.activate();
    assert(['工时记录','工時記錄','Work Hours Tracker'].includes(ext.packageJSON.displayName),'The host should localize the display name');
    report.displayName=ext.packageJSON.displayName;

    const store = new Storage(path.join(sandbox,'profile','User','globalStorage',ext.id.toLowerCase()));
    const project = folder.uri.toString();
    const uri = vscode.Uri.joinPath(folder.uri,'a.c');
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc);
    await until(()=>focused() && vscode.window.activeTextEditor===editor,'a focused VS Code window');
    let lostFocus = false;
    disposables.push(vscode.window.onDidChangeWindowState(state=>{
      if (!state.focused || state.active===false) lostFocus=true;
    }));
    const assertFocus = () => assert(focused() && !lostFocus,'Keep the isolated test window in the foreground');
    let rows = [];
    async function refresh() {
      rows = [];
      for (const date of await store.dates()) {
        const data = await store.read(date);
        assert.deepEqual(data.warnings,[]);
        for (const row of data.rows) if (row.project===project) rows.push(row);
      }
    }
    // A single project row may span both the webview and terminal. Measure
    // only the part persisted inside each independently observed interval.
    function dwell(start,end,filter) {
      return rows.reduce((total,r)=>total+(filter(r)
        ? Math.min(r.dwell,Math.max(0,Math.min(end,r.end)-Math.max(start,r.start))) : 0),0);
    }
    const isFile = r => r.uri===uri.toString();
    const isProject = r => r.kind==='project';
    async function verifyTime(label, filter, visible) {
      const start=Date.now();
      await until(async()=>{
        assertFocus();
        assert(visible(),label+' must remain active');
        await refresh();
        return dwell(start,Date.now(),filter)>=1000;
      },label+' persisted dwell');
      const end=Date.now(), ms=dwell(start,end,filter);
      assert.equal(dwell(start,end,r=>!filter(r)),0,label+' must not leak into another target');
      assert(ms<=end-start,label+' double-counted time');
      intervals.push({label,start,end,ms});
      checks.push(label+' persisted foreground dwell');
    }

    assert(await editor.edit(b=>b.insert(new vscode.Position(0,0),'TRANSIENT')));
    assert(await editor.edit(b=>b.delete(new vscode.Range(0,0,0,9))));
    assert(doc.isDirty,'Unsaved edits must be observable');
    assert(await doc.save());
    await verifyTime('editor',isFile,()=>vscode.window.activeTextEditor===editor);
    const files = rows.filter(isFile);
    assert(files.some(r=>r.added>=9 && r.deleted>=9 && r.saves>=1),'Transient edits and save must persist');
    assert.equal(files.reduce((n,r)=>n+r.keyboardEvents,0),0);
    checks.push('programmatic insert/delete and save persisted without keyboard events');

    const agent = vscode.window.createWebviewPanel('dashboardTestAgent','Synthetic Agent',
      vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]});
    disposables.push(agent);
    const nonce = randomBytes(16).toString('hex');
    let received=false;
    disposables.push(agent.webview.onDidReceiveMessage(m=>{ if (m?.test===nonce) received=true; }));
    agent.webview.html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-'+nonce+'\'">'+
      '<p>Local synthetic agent</p><script nonce="'+nonce+'">acquireVsCodeApi().postMessage({test:"'+nonce+'"})</script>';
    await until(()=>received && agent.active,'synthetic webview message');
    checks.push('local webview handshake');
    await verifyTime('webview',isProject,()=>agent.active && agent.visible);

    // Exercise the real terminal UI with a deterministic PTY, without a shell.
    const write = new vscode.EventEmitter();
    const token = 'terminal-'+nonce;
    let opened=false, input='';
    const terminal = vscode.window.createTerminal({
      name:'Dashboard test terminal', location:vscode.TerminalLocation.Editor,
      pty:{onDidWrite:write.event, open(){ opened=true; write.fire('Local PTY\r\n'); },
        close(){}, handleInput(data){ input+=data; }}
    });
    disposables.push(write,terminal);
    terminal.show(false);
    const terminalActive = () => vscode.window.activeTerminal===terminal && tab()?.input instanceof vscode.TabInputTerminal;
    await until(()=>opened && terminalActive(),'integrated terminal editor');
    terminal.sendText(token,false);
    await until(()=>input.includes(token),'synthetic terminal input');
    await verifyTime('integrated terminal',isProject,terminalActive);
    for (const r of rows.filter(isProject)) {
      assert.equal(r.uri,'');
      assert.equal(r.path,'');
      assert.equal(r.active+r.keyboardEvents+r.mouseEvents+r.saves+r.changeEvents,0);
    }

    await vscode.commands.executeCommand('dashboard.open');
    const dashboardActive = () => tab()?.label===ext.packageJSON.displayName && tab()?.input instanceof vscode.TabInputWebview;
    await until(dashboardActive,'Dashboard tab');
    await pause(250);
    const start=Date.now();
    await pause(11000);
    assertFocus();
    assert(dashboardActive(),'Dashboard must stay active during the checkpoint');
    const end=Date.now();
    const resumed = await vscode.window.showTextDocument(doc);
    await verifyTime('resumed editor',isFile,()=>vscode.window.activeTextEditor===resumed);
    assert.equal(dwell(start,end,()=>true),0,'Dashboard must stop both file and project time');
    intervals.push({label:'Dashboard',start,end,ms:0});
    checks.push('Dashboard excludes file and project dwell across a timer checkpoint');
    assertFocus();
    Object.assign(report,{passed:true,complete:true,rows});
  } catch (error) {
    report.error=error.stack;
    throw error;
  } finally {
    for (const resource of disposables.reverse()) resource.dispose();
    await fs.writeFile(output,JSON.stringify(report,null,2));
  }
};
