'use strict';
// Extension-host smoke tests. Only use a disposable profile and one synthetic folder.
// No prompts are sent. The public API exposes editor tabs and command completion,
// but cannot inspect the DOM or keyboard focus of another extension's sidebar.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {Storage} = require('../src/storage');
const {day} = require('../src/core');
const ui = require('./agent-ui.cjs');

const agents = {
  'kiro.kiro-for-vscode': {
    sidebar: ['kiroAgent.chatView.focus', 'kiroAgent.signInView.focus', 'kiroAgent.focusChatInput'],
    login: ['kiroAgent.signInView.focus'],
    editor: ['kiroAgent.sessions.moveToEditor']
  },
  'openai.chatgpt': {sidebar: ['chatgpt.openSidebar'], editor: ['chatgpt.newCodexPanel']},
  'anthropic.claude-code': {sidebar: ['claude-vscode.sidebar.open'], editor: ['claude-vscode.editor.open']},
  'saoudrizwan.claude-dev': {sidebar: ['claude-dev.SidebarProvider.focus', 'cline.focusChatInput']},
  builtin: {
    sidebar: ['workbench.action.chat.open'],
    editor: ['workbench.action.chat.openInEditor', 'workbench.action.chat.newChatEditor']
  }
};
agents['kiro.kiroAgent'] = agents['kiro.kiro-for-vscode'];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const execute = id => vscode.commands.executeCommand(id);

async function bounded(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function waitFor(predicate, label, ms = 8000) {
  const deadline = Date.now() + ms;
  do {
    if (await predicate()) return;
    await pause(100);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + label);
}

function observe() {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab?.input;
  const type = ['TabInputText','TabInputWebview','TabInputCustom','TabInputTerminal','TabInputNotebook']
    .find(name => typeof vscode[name] === 'function' && input instanceof vscode[name]);
  return {
    focused: vscode.window.state.focused,
    tab: tab ? type || input?.constructor?.name || 'unknown' : 'none',
    label: tab?.label, viewType: input?.viewType,
    activeEditor: !!vscode.window.activeTextEditor
  };
}

exports.run = async () => {
  const agent = process.env.DASHBOARD_AGENT;
  const profile = process.env.DASHBOARD_TEST_USER_DATA_DIR;
  const output = process.env.DASHBOARD_TEST_OUTPUT;
  assert(output && profile, 'An isolated user-data directory and evidence file are required');
  const result = {
    agent, vscode: vscode.version, passed: false, complete: false,
    authentication: 'No login or prompt submission attempted. Sidebar contents are not exposed by VS Code.',
    checks: [], skipped: [], commands: [], intervals: []
  };
  let fixture;
  try {
    const plan = agents[agent];
    assert(plan, 'Unknown DASHBOARD_AGENT');
    const folders = vscode.workspace.workspaceFolders;
    assert.equal(folders?.length, 1, 'Provide exactly one synthetic workspace folder');
    const folder = folders[0].uri;
    assert.equal(folder.scheme, 'file');
    const file = vscode.Uri.joinPath(folder, 'dashboard-agent-' + randomUUID() + '.txt');
    await fs.writeFile(file.fsPath, 'Synthetic foreground time test.\n', {flag:'wx'});
    fixture = file.fsPath;
    const manifest = require('../package.json');
    const dashboard = vscode.extensions.getExtension(manifest.publisher + '.' + manifest.name);
    assert(dashboard, 'Dashboard is not installed');
    await dashboard.activate();
    result.dashboard = dashboard.packageJSON.version;
    const store = new Storage(path.join(profile, 'User', 'globalStorage', dashboard.id.toLowerCase()));
    const ext = vscode.extensions.getExtension(agent === 'builtin' ? 'github.copilot-chat' : agent);
    if (agent !== 'builtin') assert(ext, 'Requested extension not installed: ' + agent);
    result.extension = {id: ext?.id || 'builtin', version: ext?.packageJSON.version || vscode.version};
    if (ext) {
      try {
        await bounded(ext.activate(), 25000, 'activation');
        result.extension.active = ext.isActive;
        assert(ext.isActive, 'Activation did not complete');
      } catch (error) {
        result.extension.error = error.message;
        if (agent !== 'builtin' && !/sign.?in|log.?in|authenticat|credential/i.test(error.message)) throw error;
        result.skipped.push('Extension activation unavailable: ' + error.message);
      }
    }
    const commands = new Set(await vscode.commands.getCommands(false));
    result.registered = [...plan.sidebar, ...(plan.editor || [])].filter(id => commands.has(id));
    const closeAll = async () => {
      await execute('workbench.action.closeAllEditors');
      await waitFor(() => observe().tab === 'none' && !observe().activeEditor, 'all editors closed');
    };
    async function projectRows(start) {
      const rows = [];
      for (const date of new Set([day(start), day(Date.now())])) {
        const snapshot = await store.read(date);
        assert.deepEqual(snapshot.warnings, []);
        for (const row of snapshot.rows) if (row.project === folder.toString()) rows.push(row);
      }
      return rows;
    }
    async function checkpoint(start, until) {
      await execute('dashboard.open');
      await waitFor(() => observe().tab === 'TabInputWebview' && observe().label === dashboard.packageJSON.displayName, 'active Dashboard');
      let rows;
      await waitFor(async () => {
        rows = await projectRows(start);
        return rows.some(row => row.end >= until);
      }, 'persisted project time through ' + until, 13000);
      return rows;
    }
    const total = rows => rows.reduce((sum, row) => sum + row.dwell, 0);
    async function openSurface(kind, ids) {
      for (const id of ids) {
        const entry = {id, kind, registered: commands.has(id)};
        result.commands.push(entry);
        if (!entry.registered) continue;
        try {
          const value = await bounded(execute(id), 8000, id);
          entry.returned = value == null || typeof value === 'boolean' ? String(value) : typeof value;
          if (value === false) continue;
          if (kind === 'editor') {
            await waitFor(() => !['none','TabInputText'].includes(observe().tab), 'agent editor tab', 3500);
          }
          await pause(600);
          entry.observed = observe();
          try { entry.ui = await ui.inspect(profile); }
          catch (error) { entry.uiError = error.message.slice(0,160); }
          if (entry.ui?.frames.some(frame=>frame.login) && !result.skipped.includes('Sign-in UI detected. No authenticated chat tested.')) {
            result.skipped.push('Sign-in UI detected. No authenticated chat tested.');
          }
          return id;
        } catch (error) {
          entry.error = error.message;
          entry.observed = observe();
        }
      }
      return null;
    }

    async function measure(name, withFile, kind) {
      await closeAll();
      if (withFile) {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), {preview:false});
        await waitFor(() => vscode.window.activeTextEditor?.document.uri.toString() === file.toString(), 'fixture editor');
      }
      const command = kind && await openSurface(kind, plan[kind]);
      if (kind && !command) {
        result.skipped.push(name + ': unavailable command or view. See command evidence.');
        return;
      }
      await waitFor(() => vscode.window.state.focused, 'foreground test window');
      const before = observe();
      if (kind === 'editor' && ['none','TabInputText'].includes(before.tab)) {
        result.skipped.push(name + ': command did not leave an agent editor open');
        return;
      }
      if (kind==='editor' && agent==='kiro.kiroAgent') {
        await execute('workbench.action.moveEditorToRightGroup');
        await waitFor(()=>vscode.window.tabGroups.all.length>1 &&
          observe().viewType==='kiro.views.agentChat','Kiro chat beside the code editor');
        result.splitEditor = observe();
      }
      const started = Date.now();
      const interval = {name, command, before, started, focusLost:false};
      result.intervals.push(interval);
      const listener = vscode.window.onDidChangeWindowState(state => {
        if (!state.focused) interval.focusLost = true;
      });
      try {
        if (agent==='kiro.kiroAgent' && name==='sidebar-no-editor' && process.env.DASHBOARD_UI_PROBE==='1') {
          interval.ui=await ui.inspect(profile,true);
          if (!interval.ui?.draftVerified) result.skipped.push('No editable Kiro draft field detected');
        }
        await pause(1900);
      } finally { listener.dispose(); }
      interval.after = observe();
      const ended = Date.now();
      interval.elapsedMs = ended - started;
      assert(!interval.focusLost && interval.after.focused, name + ': test window lost focus');
      const rows = await checkpoint(started, ended);
      // Exclude setup, sidebar activation latency, prior scenarios and Dashboard itself.
      let fileMs = 0, projectOnlyMs = 0;
      for (const row of rows) {
        const overlap = Math.min(ended, row.end) - Math.max(started, row.start);
        if (overlap <= 0 || !row.dwell) continue;
        const amount = overlap * row.dwell / (row.end - row.start);
        if (row.kind === 'project') projectOnlyMs += amount;
        else fileMs += amount;
      }
      const dwell = fileMs + projectOnlyMs;
      Object.assign(interval, {
        projectDwellMs: Math.round(dwell), projectOnlyMs: Math.round(projectOnlyMs),
        fileMs: Math.round(fileMs), cumulativeDwellMs: total(rows)
      });
      assert(dwell >= 0.85 * interval.elapsedMs, name + ': foreground project clock stalled');
      assert(dwell <= interval.elapsedMs + 50, name + ': foreground project clock counted twice');
      if (before.tab === 'none' && interval.after.tab === 'none' || kind === 'editor') {
        assert(fileMs <= 100, name + ': incorrectly charged an inactive file');
      }
      if (!kind && withFile) assert(fileMs >= interval.elapsedMs * 0.85, 'File control must bill a real file');
      result.checks.push(name);
    }
    await closeAll();
    await waitFor(() => vscode.window.state.focused, 'foreground window');
    await measure('file-control', true);
    await measure('no-editor-control', false);
    await measure('sidebar-with-file', true, 'sidebar');
    await measure('sidebar-no-editor', false, 'sidebar');
    if (agent.startsWith('kiro.')) {
      if (agent==='kiro.kiro-for-vscode') await measure('sign-in-surface',false,'login');
      assert(result.checks.includes('sidebar-no-editor'),'No Kiro sidebar command completed');
      if (process.platform==='linux' && process.env.DASHBOARD_UI_PROBE==='1') {
        await closeAll();
        await openSurface('sidebar',plan.sidebar);
        const gap = await ui.switchAway(waitFor,()=>vscode.window.state.focused,pause);
        await pause(1700);
        const end = Date.now();
        const rows = await checkpoint(gap.start,end);
        const overlap = (start,until)=>rows.reduce((sum,row)=>sum+(row.dwell ?
          Math.max(0,Math.min(until,row.end)-Math.max(start,row.start)) : 0),0);
        const billed = overlap(gap.start,gap.end);
        result.background = {elapsed:gap.end-gap.start, billed, resumed:overlap(gap.end,end)};
        assert.equal(billed,0,'Another foreground application must pause the clock');
        assert(result.background.resumed>=1400,'Foreground timing did not resume');
        result.checks.push('external-application-blur-and-resume');
      }
    }
    if (plan.editor) await measure('editor-tab', true, 'editor');
    result.passed = true;
    result.complete = result.skipped.length === 0;
  } catch (error) {
    result.error = error.stack;
    result.finalState = observe();
    throw error;
  } finally {
    await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n');
    if (fixture) await fs.rm(fixture, {force:true});
  }
};
