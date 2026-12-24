'use strict';
// Render the shipped report with one coherent local example, 09:00–10:30.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
const {summarize}=require('../src/core');
const {compactTimeline}=require('../src/timeline');
async function run(){
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:840,height:520},deviceScaleFactor:2,locale:'zh-CN'});
    const base=new Date(2026,11,23,9).getTime();
    const file=(from,min,projectName,path,added=0,deleted=0,keyboardEvents=0)=>({
      id:String(from),project:'file:///demo/'+projectName,projectName,
      uri:path?'file:///demo/'+path:'',path,kind:path?undefined:'project',
      start:base+from*60000,end:base+(from+min)*60000,dwell:min*60000,
      active:path?Math.max(min-1,0)*60000:0,metricsVersion:2,added,deleted,keyboardEvents
    });
    const rows=[
      file(0,22,'音频引擎','src/processor.ts',180,46,319),
      file(22,8,'音频引擎',''),
      file(30,15,'音频引擎','test/processor.test.ts',94,12,128),
      file(45,15,'降噪组件','src/denoise.c',110,24,167),
      file(60,12,'音频引擎','src/processor.ts',138,18,201),
      file(72,5,'降噪组件','src/denoise.c',16,4,36)
    ];
    const data={type:'data',date:'2026-12-23',groups:summarize(rows),timeline:compactTimeline(rows),warnings:[]};
    await page.setContent((await fs.readFile('media/index.html','utf8')).replaceAll('__NONCE__','readme'));
    await page.evaluate(d=>{document.body.className='vscode-dark';window.postMessage(d,'*')},data);
    await page.locator('[data-expand]').first().click();
    assert.equal(await page.locator('tfoot .dwell').textContent(),'01:17:00');
    assert.equal(await page.locator('.project-time .dwell').textContent(),'00:08:00');
    await page.evaluate(()=>document.fonts.ready);
    const snap=async(name,element)=>{
      await page.mouse.move(830,500);
      await page.evaluate(()=>document.activeElement?.blur());
      const {y,height}=await page.locator(element).boundingBox();
      await page.screenshot({path:'docs/images/dashboard-'+name+'.png',clip:{x:0,y:0,width:840,height:Math.ceil(y+height)+6}});
    };
    await snap('table','table');
    await page.locator('#timelineTab').click();
    assert.equal(await page.locator('.bucket').count(),3);
    assert.match(await page.locator('.idle-card').textContent(),/13分钟/);
    await snap('timeline','.timeline');
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
