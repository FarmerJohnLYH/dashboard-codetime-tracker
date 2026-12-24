'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

function validateProfile(profile,platform=process.platform) {
  // VS Code creates a Unix socket beneath user-data-dir; sockaddr_un is short.
  if (platform!=='win32' && Buffer.byteLength(path.join(profile,'1.99-main.sock'))>100)
    throw Error('VS Code IPC 路径过长，会触发 listen EINVAL；请将独立 user-data-dir 放到 /tmp 等短路径。');
}

function run() {
  require('./check-runtime.cjs').check();
  if (process.platform==='win32' && !process.env.VSCODE_PATH)
    throw Error('Windows 真实宿主测试请将 VSCODE_PATH 指向 Code.exe。');
  const executable = process.env.VSCODE_PATH || (process.platform==='darwin'
    ? '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' : 'code');
  const root = path.resolve(__dirname,'..');
  const sandbox = fs.mkdtempSync(path.join(process.platform==='win32'?os.tmpdir():'/tmp','dash-host-'));
  const profile = path.join(sandbox,'profile'), workspace = path.join(sandbox,'workspace');
  const resultPath = path.join(sandbox,'integration-result.json');
  validateProfile(profile);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace,'a.c'),'int a;\n');
  fs.mkdirSync(path.join(profile,'User'),{recursive:true});
  fs.writeFileSync(path.join(profile,'User','settings.json'),JSON.stringify({
    'workbench.startupEditor':'none', 'window.restoreWindows':'none', 'telemetry.telemetryLevel':'off',
    'extensions.autoCheckUpdates':false, 'extensions.autoUpdate':false, 'files.autoSave':'off'
  }));

  const args = [
    '--user-data-dir',profile,'--extensions-dir',path.join(sandbox,'extensions'),
    '--extensionDevelopmentPath='+root,'--extensionTestsPath='+path.join(root,'test','integration.cjs'),
    '--disable-extensions','--skip-welcome','--skip-release-notes','--disable-workspace-trust',
    '--disable-updates','--new-window','--wait',workspace
  ];
  // Avoid routing commands to an existing VS Code instance or portable profile.
  const env = {...process.env, DASHBOARD_TEST_SANDBOX:sandbox};
  for (const key of ['VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','VSCODE_PORTABLE','ELECTRON_RUN_AS_NODE']) delete env[key];
  console.log('Isolated VS Code profile: '+profile);
  const result = spawnSync(executable,args,{stdio:'inherit',timeout:120000,env});
  if (result.error) throw result.error;
  // Only consume this invocation's result. A stale report can never pass the test.
  if (!fs.existsSync(resultPath)) throw Error('VS Code produced no test report (exit '+result.status+')');
  const report = JSON.parse(fs.readFileSync(resultPath,'utf8'));
  const output = path.resolve(process.env.DASHBOARD_TEST_OUTPUT || path.join(root,'review','host-result.json'));
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.copyFileSync(resultPath,output);
  console.log(JSON.stringify(report,null,2));
  if (result.status!==0 || !report.passed || !report.complete) throw Error(report.error || 'VS Code integration incomplete');
}

if (require.main===module) {
  try { run(); } catch (error) { console.error(error); process.exitCode=1; }
}
module.exports={validateProfile};
