'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const pkg=require('../package.json');

test('renaming leaves extension identity, command IDs and settings intact',()=>{
  assert.equal(pkg.publisher+'.'+pkg.name,'YuanhaoLiu.dashboard-simple-code-time-tracker');
  assert.deepEqual(pkg.contributes.commands.map(c=>c.command),['dashboard.open','dashboard.export']);
  assert.deepEqual(Object.keys(pkg.contributes.configuration.properties),['dashboard.idleMinutes']);
  assert.equal(pkg.displayName,'%displayName%');
});
for (const [locale,expected] of [['','Work Hours Tracker'],['.zh-cn','工时记录'],['.zh-tw','工時記錄']]) {
  test('manifest has complete translations for '+expected,()=>{
    const labels=require('../package.nls'+locale+'.json');
    assert.equal(labels.displayName,expected);
    for (const [,key] of JSON.stringify(pkg).matchAll(/%([\w.]+)%/g)) assert(labels[key]?.trim(),key);
    for (const c of pkg.contributes.commands) assert.equal(c.category,pkg.displayName);
    assert.equal(pkg.contributes.configuration.title,pkg.displayName);
  });
}
