'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const vscode = require('vscode');
const {Storage} = require('../src/storage');

const pause = ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate, label, timeout=25000) {
  const limit = Date.now()+timeout;
  while (Date.now()<limit) {
    if (await predicate()) return;
    await pause(200);
  }
  throw Error('Timed out waiting for '+label);
}

exports.run = async () => {
  const tmp = process.env.DASHBOARD_REMOTE_TMP;
  assert(tmp && /^\/tmp\/d-remote-[a-zA-Z0-9]+$/.test(tmp),'Expected isolated local UI extension host');
  const report = {passed:false,vscode:vscode.version};
  const disposables = [];
  try {
    await until(()=>vscode.env.remoteName==='ssh-remote' && vscode.workspace.workspaceFolders?.length===1,
      'Remote SSH authority',120000);
    const root = vscode.workspace.workspaceFolders[0].uri;
    assert.equal(root.scheme,'vscode-remote');
    assert.equal(root.authority,'ssh-remote+dashloop');
    assert.equal(root.path,'/home/smoke/project');
    const proof = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root,'proof.txt'));
    assert.equal(Buffer.from(proof).toString('utf8').trim(),'dashboard-remote-fixture');
    const ssh = vscode.extensions.getExtension('ms-vscode-remote.remote-ssh');
    assert(ssh?.isActive,'The Microsoft Remote SSH provider must be active');
    report.remoteSSH=ssh.packageJSON.version;
    report.authority=root.authority;

    const manifest = require('../package.json');
    const ext = vscode.extensions.getExtension(manifest.publisher+'.'+manifest.name);
    assert.equal(ext?.extensionKind,vscode.ExtensionKind.UI);
    assert.equal(ext.extensionUri.scheme,'file');
    assert.equal(await fs.realpath(ext.extensionPath),await fs.realpath(path.resolve(__dirname,'..')));
    await ext.activate();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const panel = vscode.window.createWebviewPanel('dashboardRemoteTest','Synthetic Remote Agent',
      vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]});
    disposables.push(panel);
    const nonce = randomBytes(16).toString('hex');
    let received=false;
    disposables.push(panel.webview.onDidReceiveMessage(m=>{ if (m?.proof===nonce) received=true; }));
    panel.webview.html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-'+nonce+'\'">'+
      '<p>Offline test</p><script nonce="'+nonce+'">acquireVsCodeApi().postMessage({proof:"'+nonce+'"})</script>';
    const active = () => panel.active && panel.visible && vscode.window.state.focused && !vscode.window.activeTextEditor;
    await until(()=>received && active(),'webview handshake with no text editor');
    const store = new Storage(path.join(tmp,'profile','User','globalStorage',ext.id.toLowerCase()));
    const start=Date.now();
    let lost=false;
    disposables.push(vscode.window.onDidChangeWindowState(s=>{ if (!s.focused) lost=true; }));
    await until(async()=>{
      assert(!lost && active(),'Webview must remain foreground without a text editor');
      let elapsed=0;
      for (const date of await store.dates()) {
        const {rows,warnings} = await store.read(date);
        assert.deepEqual(warnings,[]);
        for (const row of rows) {
          if (row.end<=start || row.dwell===0) continue;
          assert.equal(row.project,root.toString());
          assert.equal(row.kind,'project');
          assert.equal(row.path,'');
          assert.equal(row.uri,'');
          assert.equal(row.active+row.saves+row.keyboardEvents+row.mouseEvents+row.changeEvents,0);
          elapsed+=Math.min(row.dwell,row.end-Math.max(start,row.start));
        }
      }
      report.localProjectDwellMs=elapsed;
      assert(elapsed<=Date.now()-start,'Foreground time was counted twice');
      return elapsed>=1000;
    },'persisted local UI storage for remote project');
    panel.dispose();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const command='kiroAgent.chatView.focus';
    await until(async()=>(await vscode.commands.getCommands(false)).includes(command),
      'remote Kiro view command',120000);
    await vscode.commands.executeCommand(command);
    await pause(1000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await until(()=>vscode.window.state.focused && !vscode.window.activeTextEditor,'remote sidebar focus');
    const sidebarStart=Date.now();
    await pause(2500);
    const sidebarEnd=Date.now();
    assert(!lost && !vscode.window.activeTextEditor,'Remote chat must stay in the foreground with no editor');
    await vscode.commands.executeCommand('dashboard.open');
    await until(async()=>{
      let billed=0;
      for(const date of await store.dates()){
        const {rows}=await store.read(date);
        for(const row of rows){
          if(row.project!==root.toString() || row.kind!=='project') continue;
          billed+=Math.max(0,Math.min(row.end,sidebarEnd)-Math.max(row.start,sidebarStart));
        }
      }
      report.kiro={command,elapsedMs:sidebarEnd-sidebarStart,billedMs:billed};
      assert(billed<=sidebarEnd-sidebarStart);
      return billed===sidebarEnd-sidebarStart;
    },'project time after the remote Kiro sidebar command');
    report.passed=true;
  } catch (error) {
    report.error=error.stack;
    throw error;
  } finally {
    for (const disposable of disposables.reverse()) disposable.dispose();
    await fs.writeFile(path.join(tmp,'report.json'),JSON.stringify(report,null,2)+'\n');
  }
};
