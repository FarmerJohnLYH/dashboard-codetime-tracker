'use strict';
// For the CI runner's fresh, signed-out IDE only. Only inspect visibility and
// element types or exercise a known synthetic unsent draft. Do not collect page text, messages, account data or URLs.
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync,spawn} = require('node:child_process');
const assert = require('node:assert/strict');

exports.inspect = async (profile,draft=false) => {
  if (process.env.DASHBOARD_UI_PROBE !== '1') return;
  const port = Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  assert(Number.isInteger(port) && port>0);
  const {chromium} = require('playwright');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:4000});
  try {
    const page = browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('workbench'));
    assert(page, 'No IDE workbench found');
    const info = await page.evaluate(()=>{
      const visible = e=>e.getClientRects().length>0 && e.clientWidth>0 && e.clientHeight>0 && getComputedStyle(e).visibility==='visible';
      const views = [...document.querySelectorAll('[id],[data-view-id]')].flatMap(e=>{
        const id = e.getAttribute('data-view-id') || e.id;
        return /^(kiroAgent\.|chatgpt\.|claude[-.]|cline\.|workbench\.panel\.chat|workbench\.view\.chat)/i.test(id) && visible(e) ? [id] : [];
      });
      return {views:[...new Set(views)],visibleWebviews:[...document.querySelectorAll('iframe.webview')].filter(visible).length};
    });
    info.frames = [];
    for (const frame of page.frames()) {
      if (frame===page.mainFrame()) continue;
      try {
        if (!await (await frame.frameElement()).isVisible()) continue;
        const flags = await frame.evaluate(()=>{
          const shown = e=>e.getClientRects().length>0 && e.clientWidth>0 && e.clientHeight>0;
          const login = [...document.querySelectorAll('a,button,[role=button]')].some(el=>shown(el) && /sign in|log in|login|continue with/i.test(el.innerText));
          const input = [...document.querySelectorAll('textarea,[contenteditable=true]')].some(shown);
          return {login,input};
        });
        if (flags.input || flags.login) info.frames.push(flags);
        if (draft && flags.input && !info.draftVerified) {
          const field = frame.locator('[contenteditable=true]:visible,textarea:visible').first();
          const sample = '演示计时 Dashboard 141';
          // Only the fresh offline Kiro IDE profile. Never submit a prompt.
          await field.focus({timeout:1800});
          await page.keyboard.insertText(sample);
          await page.waitForTimeout(350);
          info.draftVerified = await field.evaluate((el,value)=>(el.value ?? el.textContent).includes(value),sample);
          if (info.draftVerified) await field.fill('',{timeout:1800});
        }
      } catch { /* a transitioning webview can already have closed */ }
    }
    return info;
  } finally { await browser.close(); }
};

// A second real application on the runner's isolated X display takes focus.
// No window titles, clipboard, system-wide hooks or synthetic keys are used.
exports.switchAway = async (waitFor, focused, pause) => {
  const xdo = (...args)=>execFileSync('xdotool',args,{encoding:'utf8',timeout:3000}).trim();
  const original = xdo('getwindowfocus','-f');
  const other = spawn('xmessage',['-title','DashboardFocusTest','Isolated second application'],{stdio:'ignore'});
  try {
    let id;
    await waitFor(()=>{
      try { id = xdo('search','--onlyvisible','--name','^DashboardFocusTest$').split('\n')[0]; } catch {}
      return !!id;
    },'second application');
    xdo('windowfocus',id);
    await waitFor(()=>!focused(),'IDE blur');
    const start = Date.now();
    await pause(2600);
    assert(!focused(),'IDE unexpectedly regained focus');
    return {start,end:Date.now()};
  } finally {
    xdo('windowfocus',original);
    other.kill();
    await waitFor(focused,'IDE refocus');
  }
};
