'use strict';
// Run only with a disposable OS account, e.g. a fresh hosted CI runner.
// A separate profile for each extension prevents cross-agent interference.
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const versions = {
  'kiro.kiro-for-vscode': '1.7.76',
  'openai.chatgpt': '26.51218.51550',
  'anthropic.claude-code': '2.1.358',
  'saoudrizwan.claude-dev': '4.1.30',
  'kiro.kiro-agent': null,
  builtin: null
};
const agent = process.env.DASHBOARD_AGENT;
const executable = process.env.VSCODE_PATH;
assert(Object.hasOwn(versions, agent) && executable);
const root = path.resolve(__dirname,'..');
const tmp = fs.mkdtempSync(path.join(process.platform==='win32' ? os.tmpdir() : '/tmp','d-agent-'));
const profile = path.join(tmp,'user'), workspace = path.join(tmp,'sample');
const output = path.join(tmp,'result.json');
fs.mkdirSync(path.join(profile,'User'), {recursive:true});
fs.mkdirSync(workspace);
fs.writeFileSync(path.join(profile,'User/settings.json'), JSON.stringify({
  'telemetry.telemetryLevel':'off', 'extensions.autoUpdate':false,
  'extensions.autoCheckUpdates':false, 'workbench.startupEditor':'none',
  'window.restoreWindows':'none', 'update.mode':'none', 'workbench.tips.enabled':false
}));
const env = {...process.env, DASHBOARD_TEST_USER_DATA_DIR:profile, DASHBOARD_TEST_OUTPUT:output};
for (const key of ['VSCODE_PORTABLE','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','ELECTRON_RUN_AS_NODE']) delete env[key];
const flags = ['--user-data-dir',profile,'--extensions-dir',path.join(tmp,'ext')];
if (versions[agent]) {
  // Windows archives may keep the application under a build-specific directory.
  const dir = path.dirname(executable);
  const paths = process.platform==='darwin' ? ['../Resources/app/out/cli.js'] :
    ['resources/app/out/cli.js', ...fs.readdirSync(dir).map(p=>p+'/resources/app/out/cli.js')];
  const cli = paths.map(p=>path.resolve(dir,p)).find(p=>fs.existsSync(p));
  assert(cli,'VS Code CLI was not found in this build');
  const version = versions[agent];
  const result = spawnSync(executable,[cli,...flags,'--install-extension',agent+'@'+version,'--force'],
    {env:{...env,ELECTRON_RUN_AS_NODE:'1'},stdio:'inherit',timeout:180000});
  if (result.error) throw result.error;
  assert.equal(result.status,0,'Marketplace install failed');
}
if (env.DASHBOARD_UI_PROBE==='1') {
  assert(env.GITHUB_ACTIONS==='true', 'Run the optional UI probe on disposable runners only');
  flags.push('--remote-debugging-address=127.0.0.1','--remote-debugging-port=0');
}
const host = spawnSync(executable,[...flags,'--extensionDevelopmentPath='+root,
  '--extensionTestsPath='+path.join(root,'test','agents.cjs'),'--skip-welcome','--skip-release-notes',
  '--disable-workspace-trust','--disable-updates','--new-window','--wait',workspace],
  {env,stdio:'inherit',timeout:160000});
if (host.error) throw host.error;
assert(fs.existsSync(output),'The extension host exited without a result: '+host.status);
const result = JSON.parse(fs.readFileSync(output,'utf8'));
console.log('AGENT_RESULT '+JSON.stringify(result));
assert.equal(host.status,0);
assert(result.passed, result.error);
if (versions[agent]) assert.equal(result.extension.version,versions[agent]);
