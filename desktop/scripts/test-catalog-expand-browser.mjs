/* global window, document, MutationObserver, requestAnimationFrame */
// Production desktop bundle in Chrome with an isolated, JSON-serialized Tauri bridge.
// CATALOG_DIST points to an old/new build. CATALOG_FIXTURE optionally supplies one real-format
// 50-difficulty set or its enclosing BeatmapPageResponse. No native library is accessed.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {installCatalogBridge} from './catalog-browser-fixture.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const dist=path.resolve(process.env.CATALOG_DIST||fileURLToPath(new URL('../dist/',import.meta.url)))
const trials=Number(process.env.CATALOG_TRIALS||7), origin='http://127.0.0.1:41811'
assert.ok(Number.isInteger(trials)&&trials>=1&&trials<=100)
function fallbackSample(){
  const folder='C:/SyntheticSongs/2147000 Artist - 星光 (Fixture)', setKey=folder.toLowerCase()
  const difficulties=Array.from({length:50},(_,i)=>{
    const version='难度 '+String(i+1).padStart(2,'0'),rel='Artist - 星光 (Mapper) ['+version+'].osu'
    return {relativePath:rel,path:folder+'/'+rel,audioPath:folder+'/audio.mp3',backgroundPath:folder+'/cover.jpg',
      folder,setKey,title:'Starlight',titleUnicode:'星光',artist:'Artist',artistUnicode:'创作者',creator:'Mapper',version,source:'本地样本',
      tags:'rhythm synth instrumental',beatmapId:4390000+i,setId:2147000,mode:0,ar:8,cs:4,od:7,hp:5,bpm:180,bpmMin:180,bpmMax:180,
      lengthSeconds:154,drainSeconds:145,addedMs:1700000000000,modifiedMs:1710000000000,hasModified:true,stars:2+i/10,statusCode:4,played:null}
  })
  return {setKey,representative:difficulties[0],coverDiff:difficulties[0],difficulties,maxStars:6.9,addedMs:1700000000000,modifiedMs:1710000000000}
}
const fixture=process.env.CATALOG_FIXTURE && JSON.parse(readFileSync(process.env.CATALOG_FIXTURE,'utf8').replace(/^\uFEFF/,''))
const sample=fixture ? (fixture.sets?.[0]??fixture) : fallbackSample()
assert.equal(sample.difficulties.length,50)
const sha=value=>createHash('sha256').update(value).digest('hex')
const sampleSha256=sha(JSON.stringify(sample))
const expected=process.env.CATALOG_EXPECT||'auto'
assert.ok(['legacy','paged','auto'].includes(expected))
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,headless:true})
try{
 const runs=[]
 for(let n=0;n<trials;n++){
  const page=await browser.newPage({viewport:{width:1280,height:720},serviceWorkers:'block'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin) return route.abort()
    const file=path.resolve(dist,'.'+(url.pathname==='/'?'/index.html':url.pathname))
    if(path.relative(dist,file).startsWith('..')||!existsSync(file)||!statSync(file).isFile()) return route.fulfill({status:404,contentType:'application/json',body:'{}'})
    return route.fulfill({path:file})
  })
  await page.addInitScript(installCatalogBridge,{groupCount:1,hugeGroupSize:50,sample,measure:true})
  await page.addLocatorHandler(page.getByRole('dialog',{name:'使用教程'}),()=>page.keyboard.press('Escape'))
  await page.goto(origin)
  await page.getByTestId('nav-beatmaps').click()
  const list=page.locator('.hsb-bml-list')
  const open=page.getByRole('button',{name:'展开难度'})
  await open.waitFor()
  await open.focus()
  const before=await page.evaluate(()=>window.catalogMessages.slice())
  const kind=before.some(x=>x.cmd==='query_local_beatmap_summary_page_cmd')?'paged':'legacy'
  if(expected!=='auto') assert.equal(kind,expected)
  const ready=index=>page.locator('[data-difficulty-index="'+index+'"]').filter({hasText:sample.difficulties[index].version})
  // Measure the actual Enter event -> content committed, then through a paint opportunity.
  // A polling or Playwright RPC delay is not part of either duration.
  await page.evaluate(version=>{
    window.expandTiming=null
    document.addEventListener('keydown',function start(e){
      if(e.key!=='Enter') return
      document.removeEventListener('keydown',start,true)
      const t=performance.now()
      const observer=new MutationObserver(()=>{
        const row=document.querySelector('[data-difficulty-index="0"] .hsb-bml-diff-name')
        if(!row||row.textContent!==version) return
        observer.disconnect()
        const domMs=performance.now()-t
        requestAnimationFrame(()=>requestAnimationFrame(()=>{window.expandTiming={domMs,paintMs:performance.now()-t}}))
      })
      observer.observe(document.body,{subtree:true,childList:true,characterData:true})
    },true)
  },sample.difficulties[0].version)
  await open.press('Enter')
  await page.waitForFunction(()=>window.expandTiming!==null)
  const timing=await page.evaluate(()=>window.expandTiming)
  const afterOpen=await page.evaluate(()=>window.catalogMessages.slice())
  const keyTransitions=[]
  for(const index of [15,31]){
    await list.evaluate((el,i)=>{el.scrollTop=i*42-180},index)
    await ready(index).focus()
    await page.keyboard.press('Tab')
    await page.waitForFunction(i=>Number(document.activeElement?.dataset.difficultyIndex)===i,index+1)
    await ready(index+1).waitFor()
    await page.keyboard.press('Shift+Tab')
    await page.waitForFunction(i=>Number(document.activeElement?.dataset.difficultyIndex)===i,index)
    keyTransitions.push([index,index+1,index])
  }
  await list.evaluate(el=>{el.scrollTop=el.scrollHeight})
  await ready(49).waitFor()
  const tailName=await ready(49).locator('.hsb-bml-diff-name').textContent()
  assert.equal(tailName,sample.difficulties[49].version)
  const all=await page.evaluate(()=>window.catalogMessages)
  const detail=all.filter(x=>x.cmd==='query_local_beatmap_difficulty_page_cmd')
  if(kind==='paged'){
    assert.ok(detail.length>=4 && detail.every(x=>x.limit<=16 && x.items<=16))
    assert.equal(new Set(detail.map(x=>x.offset)).size,detail.length,'no duplicate detail page for this tiny working set')
    assert.deepEqual(detail.map(x=>x.offset).sort((a,b)=>a-b),[0,16,32,48])
  } else assert.equal(detail.length,0)
  assert.deepEqual(errors,[])
  function totals(msgs){return {calls:msgs.length,requestBytes:msgs.reduce((s,x)=>s+x.requestBytes,0),responseBytes:msgs.reduce((s,x)=>s+x.responseBytes,0)}}
  runs.push({kind,...timing,before:totals(before),expand:totals(afterOpen.slice(before.length)),openCumulative:totals(afterOpen),throughEnd:totals(all),keyTransitions,
    commands:all.map(({cmd,offset,limit,requestBytes,responseBytes})=>({cmd,offset,limit,requestBytes,responseBytes}))})
  await page.close()
 }
 const sorted=key=>runs.map(r=>r[key]).sort((a,b)=>a-b)
 const median=key=>{const a=sorted(key);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2}
 const report={fixture:sampleSha256,distIndex:sha(readFileSync(path.join(dist,'index.html'))),browser:browser.version(),viewport:[1280,720],trials,
   medianDomMs:median('domMs'),medianPaintMs:median('paintMs'),runs}
 if(process.env.CATALOG_OUTPUT)writeFileSync(process.env.CATALOG_OUTPUT,JSON.stringify(report,null,2)+'\n')
 console.log(JSON.stringify({...report,runs:undefined,sample:runs[0],domMs:sorted('domMs'),paintMs:sorted('paintMs')}))
}finally{await browser.close()}
