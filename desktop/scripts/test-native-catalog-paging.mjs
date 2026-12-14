/* global window, document, location, MutationObserver, requestAnimationFrame */
// Windows integration test. Serve built assets to the debug app on its fixed dev origin.
// NATIVE_CATALOG_BEFORE optionally pairs an older dist with the same native binary and Songs fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const desktop = fileURLToPath(new URL('../', import.meta.url));
const exe = path.resolve(process.env.HSB_TEST_DESKTOP_EXE || path.join(desktop, 'src-tauri/target/debug/hitsoundbox-desktop.exe'));
await stat(exe);
const current = path.resolve(process.env.CATALOG_DIST || path.join(desktop, 'dist'));
const before = process.env.NATIVE_CATALOG_BEFORE && path.resolve(process.env.NATIVE_CATALOG_BEFORE);
const temp = await mkdtemp(path.join(os.tmpdir(), 'hsb-native-catalog-'));
const profile = path.join(temp, 'profile'), songs = path.join(temp, 'Songs'), set = path.join(songs, 'Fixture');
let app, browser, root = before || current;
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:1420');
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(404, {'Content-Type':'application/json'}); res.end('{}'); return;
    }
    const rel = ['/','/beatmaps','/editor'].includes(url.pathname) ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) || !(await stat(file)).isFile()) { res.writeHead(404).end(); return; }
    const types = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png'};
    res.writeHead(200, {'Content-Type':types[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-store'});
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch { res.writeHead(404).end(); }
});
async function waitValue(f, timeout=30000) {
  const until=Date.now()+timeout;
  for(;;){ const v=await f(); if(v) return v; if(app?.exitCode != null || Date.now()>until) throw Error('Native fixture unavailable (exit '+app?.exitCode+'): ' + f.toString().slice(0,200) + '\n' + await readFile(path.join(profile,'startup.log'),'utf8').catch(()=>'')); await delay(100); }
}
const totals = msgs => ({ calls:msgs.length, requestBytes:msgs.reduce((n,m)=>n+m.request,0), responseBytes:msgs.reduce((n,m)=>n+m.response,0) });
try {
  await mkdir(set,{recursive:true}); await mkdir(profile);
  for(let i=0;i<50;i++) {
    const version='D'+String(i).padStart(2,'0');
    await writeFile(path.join(set, version+'.osu'), `osu file format v14

[General]
AudioFilename: test.wav
Mode: 0
[Metadata]
Title: Paging Fixture
Artist: Test Artist
Creator: Test Mapper
Version:${version}
BeatmapID:${1000+i}
BeatmapSetID:42
[Difficulty]
HPDrainRate:5
CircleSize:4
OverallDifficulty:7
ApproachRate:8
SliderMultiplier:1.4
SliderTickRate:1
[TimingPoints]
0,500,4,1,0,100,1,0
[HitObjects]
128,192,1000,1,0,0:0:0:0:
`);
  }
  await writeFile(path.join(profile,'settings.json'),JSON.stringify({localSongsFolder:songs,width:1280,height:720,updateNotifications:false}));
  await new Promise((ok,fail)=>server.once('error',fail).listen(1420,'127.0.0.1',ok));
  // Custom profile also isolates Tauri's single-instance handling and authentication.
  const probe=createServer();
  await new Promise((ok,fail)=>probe.once('error',fail).listen(0,'127.0.0.1',ok));
  const backendPort=String(probe.address().port);
  await new Promise(ok=>probe.close(ok));
  app=spawn(exe,['--data-dir',profile,'--api-base','http://127.0.0.1:1420','--page','beatmaps'],{
    windowsHide:true,stdio:['ignore','ignore','inherit'],env:{...process.env, HSB_LOCAL_PORT:backendPort, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-background-networking --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ipc.localhost"'}});
  const portFile=path.join(profile,'webview2','EBWebView','DevToolsActivePort');
  const port=await waitValue(async()=>Number((await readFile(portFile,'utf8').catch(()=>'' )).split(/\s/)[0]));
  browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  const context=browser.contexts()[0], page=await waitValue(async()=>context.pages().find(p=>p.url().startsWith('http://127.0.0.1:1420/')));
  page.setDefaultTimeout(20000);
  await page.addLocatorHandler(page.getByRole('dialog',{name:'使用教程'}),()=>page.keyboard.press('Escape'));
  // Count the actual Tauri custom-protocol JSON bodies. No credentials or unrelated IPC are collected.
  await page.addInitScript(()=>{
    window.catalogTraffic=[];
    const fetchImpl=window.fetch.bind(window);
    window.fetch=async(input,init)=>{
      const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
      if (url.hostname!=='ipc.localhost' || !/^\/query_local_beatmap_(?:summary_page|difficulty_page|page)_cmd$/.test(url.pathname)) return fetchImpl(input,init);
      const args=JSON.parse(init.body), detail=url.pathname.includes('difficulty_page');
      const msg={cmd:url.pathname.slice(1),offset:args.offset,limit:args.limit,request:new Blob([init.body]).size,response:null};
      window.catalogTraffic.push(msg);
      const res=await fetchImpl(input,init);
      void res.clone().arrayBuffer().then(buf=>{
        if(detail) msg.items=JSON.parse(new TextDecoder().decode(buf)).difficulties.length;
        msg.response=buf.byteLength;
      });
      return res;
    };
  });
  // Warm the native index before either protocol is measured.
  const toggle=page.getByRole('button',{name:'展开难度',exact:true});
  await page.goto('http://127.0.0.1:1420/beatmaps');
  await toggle.waitFor();
  await page.waitForFunction(()=>document.body.innerText.includes('50 个难度'));
  const runs=[];
  const trials=Number(process.env.CATALOG_TRIALS||5);
  assert.ok(Number.isInteger(trials)&&trials>=1&&trials<=30);
  for(let i=0;i<trials;i++) for(const [name,dist] of (before ? (i%2?[['paged',current],['legacy',before]]:[['legacy',before],['paged',current]]) : [['paged',current]])) {
    root=dist;
    await page.reload(); await toggle.waitFor();
    const traffic=async()=>{
      await page.waitForFunction(()=>window.catalogTraffic.length>0 && window.catalogTraffic.every(x=>x.response!==null));
      return page.evaluate(()=>window.catalogTraffic);
    };
    const start=await traffic();
    assert.ok(start.every(m=>m.cmd===(name==='paged'?'query_local_beatmap_summary_page_cmd':'query_local_beatmap_page_cmd')));
    await toggle.focus();
    await page.evaluate(()=>{
      window.expandMs=null;
      document.addEventListener('keydown',function begin(event){
        if(event.key!=='Enter') return;
        document.removeEventListener('keydown',begin,true);
        const ts=performance.now();
        const mo=new MutationObserver(()=>{
          if(document.querySelector('[data-difficulty-index="0"] .hsb-bml-diff-name')?.textContent!=='D00') return;
          mo.disconnect(); window.expandMs=performance.now()-ts;
        }); mo.observe(document.body,{subtree:true,childList:true,characterData:true});
      },true);
    });
    await toggle.press('Enter');
    await page.waitForFunction(()=>window.expandMs!==null);
    const opened=await traffic(), expandMs=await page.evaluate(()=>window.expandMs);
    const list=page.locator('.hsb-bml-list');
    const scroll=[];
    for(const index of [15,31,47]){
      scroll.push(await list.evaluate(async(el,target)=>{
        const start=performance.now();
        el.scrollTop=target*42-150;
        for (;;) {
          await new Promise(ok=>requestAnimationFrame(ok));
          const row=el.querySelector('[data-difficulty-index="'+target+'"] .hsb-bml-diff-name');
          if (row?.textContent==='D'+target) return {target,ms:performance.now()-start, mounted:el.querySelectorAll('[data-difficulty-index]').length};
          if (performance.now()-start>10000) throw Error('Scroll did not show D'+target);
        }
      },Math.min(49,index+5)));
      await list.evaluate((el,i)=>{el.scrollTop=i*42-140},index);
      await page.locator('[data-difficulty-index="'+index+'"]').filter({hasText:'D'+index}).focus();
      await page.keyboard.press('Tab');
      await page.waitForFunction(i=>document.activeElement?.dataset?.difficultyIndex===String(i+1),index);
      await page.locator('[data-difficulty-index="'+(index+1)+'"]').filter({hasText:'D'+(index+1)}).waitFor();
      await page.keyboard.press('Shift+Tab');
      await page.waitForFunction(i=>document.activeElement?.dataset?.difficultyIndex===String(i),index);
    }
    await list.evaluate(el=>{el.scrollTop=el.scrollHeight});
    await page.getByText('D49',{exact:true}).last().waitFor();
    const all=await traffic();
    if(name==='paged') {
      assert.deepEqual(all.filter(m=>m.cmd.includes('difficulty_page')).map(m=>[m.offset,m.items]).sort((a,b)=>a[0]-b[0]),[[0,16],[16,16],[32,16],[48,2]]);
      assert.ok(opened.length>start.length && opened.length<all.length);
    }
    await list.evaluate(el=>{el.scrollTop=0});
    await page.locator('[data-difficulty-index="0"]').filter({hasText:'D00'}).waitFor();
    // Walk the entire virtual list without mouse or scripted scrolling after focus enters.
    await page.locator('[data-difficulty-index="0"]').focus();
    for(const direction of [1,-1]) for(let step=1; step<50; step++){
      const idx=direction===1?step:49-step;
      await page.keyboard.press(direction===1?'Tab':'Shift+Tab');
      assert.equal(await page.evaluate(()=>document.activeElement?.dataset.difficultyIndex),String(idx));
    }
    assert.deepEqual(await traffic(), all, 'returning through cached pages must not repeat IPC');
    await page.getByRole('button',{name:'收起难度',exact:true}).press('Enter');
    runs.push({name,expandMs,scroll,keyboardTransitions:98,initial:totals(start),open:totals(opened.slice(start.length)),all:totals(all),messages:all});
  }
  const results={runtime:browser.version(),rows:50,trials,runs};
  if(process.env.CATALOG_OUTPUT) await writeFile(process.env.CATALOG_OUTPUT,JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
} finally {
  if(browser) await browser.close().catch(()=>{});
  if(app && app.exitCode===null) app.kill();
  server.closeAllConnections(); server.close();
  // Remove only the fixture directory created by this invocation.
  if(path.dirname(temp)===path.resolve(os.tmpdir()) && path.basename(temp).startsWith('hsb-native-catalog-')) {
    await rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:350}).catch(()=>console.warn('Temporary fixture retained at',temp));
  }
}
