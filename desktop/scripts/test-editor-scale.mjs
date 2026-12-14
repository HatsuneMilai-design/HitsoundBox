// Real Chromium workers, IndexedDB and editor algorithms with deterministic data.
// Run after npm run build. PLAYWRIGHT_MODULE and CHROME_BIN are optional overrides.
/* global window, indexedDB, IDBObjectStore, Worker */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { buildSync } = createRequire(require.resolve('vite/package.json'))('esbuild')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const desktop = fileURLToPath(new URL('../', import.meta.url))
const assets = path.join(desktop, 'dist', 'assets')
const workerFile = readdirSync(assets).find(name => /^oszArchive\.worker-.*\.js$/.test(name))
assert.ok(workerFile, 'Build the desktop client first')
const bundle = buildSync({
  absWorkingDir: desktop, stdin: { resolveDir: desktop, contents: [
    "export { EditorProjectStore, ProjectAssetStore } from './src/editor/persistence/localStore'",
    "export { startupLocalCache } from './src/editor/persistence/localCache'",
    "export { EditorBeatmap } from './src/editor/beatmap/editorBeatmap'",
    "export { EditorDerivedState } from './src/editor/playfield/derivedState'",
    "export { createEmptyBeatmapData } from './src/editor/beatmap/types'",
    "export { createCircle } from './src/editor/objects/hitObject'",
    "export { SlideLoopIndex, plannedSlideLoops } from './src/editor/hitsound/slideLoop'",
    "export { snapTimeToGridLine } from './src/editor/timeline/grid'",
  ].join('\n') }, bundle: true, format: 'iife', globalName: 'EditorProbe', write: false,
  alias: { '@': path.join(desktop, 'src') }, define: { 'import.meta.env': '{}' }, logLevel: 'silent',
}).outputFiles[0].text
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const base = 'http://127.0.0.1:41812'
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === base + '/') return route.fulfill({ contentType: 'text/html', body: '<title>Editor benchmark</title>' })
    if (url === base + '/worker.js') return route.fulfill({ path: path.join(assets, workerFile) })
    return route.abort()
  })
  await page.goto(base)
  await page.addScriptTag({ content: bundle })
  const results = await page.evaluate(async () => {
    const m = window.EditorProbe, out = {}
    const requireTrue = (condition, message) => { if (!condition) throw Error(message) }
    const elapsed = start => Math.round((performance.now() - start) * 100) / 100
    // Exercise the actual Vite-built production thread, including transferred buffers.
    const entries = {}, difficulties = [], n = 3000
    const lines = Array.from({ length: n }, (_, i) => '256,192,' + i * 100 + ',1,0,0:0:0:0:').join('\n')
    for (let k = 0; k < 8; k++) {
      const version = 'd' + k, entryName = version + '.osu'
      const headers = ['osu file format v14', '[General]', 'Mode:0', '[Metadata]', 'Title:scale', 'Artist:a', 'Creator:c', 'Version:' + version, '[TimingPoints]', '0,500,4,1,0,80,1,0', '[HitObjects]']
      entries[entryName] = new TextEncoder().encode(headers.join('\n') + '\n' + lines)
      difficulties.push({ entryName, title: 'scale', artist: 'a', creator: 'c', version, mode: 0, selectable: true })
    }
    let ticks = 0, started = performance.now()
    const ticker = setInterval(() => { ticks++ }, 4)
    const worker = new Worker('/worker.js', { type: 'module' })
    const result = await new Promise((resolve, reject) => {
      worker.onmessage = e => e.data.error ? reject(Error(e.data.error)) : resolve(e.data.result)
      worker.onerror = e => reject(Error(e.message))
      worker.postMessage({ kind: 'parse', archive: { entries, difficulties, skippedEntries: [] }, difficultyEntry: 'd3.osu' }, Object.values(entries).map(bytes => bytes.buffer))
    }).finally(() => { clearInterval(ticker); worker.terminate() })
    const counts = [result.data.hitObjects.length, ...result.siblings.map(d => d.stored.beatmap.hitObjects.length)]
    requireTrue(result.data.metadata.version === 'd3' && counts.length === 8 && counts.every(c => c === n) && ticks > 0, 'worker parse or main thread progress')
    out.worker = { counts, ticks, elapsedMs: elapsed(started) }
    // Replace with a different dense map. All derived/event readers see its final state.
    const model = new m.EditorBeatmap(m.createEmptyBeatmapData()), derived = new m.EditorDerivedState(model, { formatVersion: 14 })
    let transactions = 0, rebuilds = 0, events = 0
    model.subscribeChanges(batch => { transactions++; events += batch.length })
    derived.subscribe(() => { rebuilds++ })
    const data = m.createEmptyBeatmapData()
    data.hitObjects = Array.from({ length: 12000 }, (_, i) => m.createCircle({ id: 'c' + i, time: i * 100, x: i % 512, y: i % 384 }))
    started = performance.now()
    model.replaceData(data)
    requireTrue(transactions === 1 && rebuilds === 1 && derived.objects.length === data.hitObjects.length, 'batch replacement')
    out.replaceMap = { objects: data.hitObjects.length, transactions, rebuilds, events, elapsedMs: elapsed(started) }
    derived.dispose()
    // Build a real v5 DB; the app runs its own atomic schema upgrade on first access.
    const count = 1000
    const oldDb = await new Promise((resolve, reject) => {
      const req = indexedDB.open('osu-sound-library-editor', 5)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('projects', { keyPath: 'id' })
        for (const key of ['meta', 'audio', 'backgrounds', 'embeddedSamples', 'difficulties', 'snapshots', 'extraFiles']) req.result.createObjectStore(key)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const tx = oldDb.transaction(['projects', 'meta'], 'readwrite')
    for (let i = 0; i < count; i++) tx.objectStore('projects').put({ id: 'p' + i, name: 'draft-' + i, updatedAt: i + 10, payload: 'a'.repeat(32768) })
    tx.objectStore('meta').put('p5', 'lastOpenedProjectId')
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error) })
    oldDb.close()
    const reads = []
    for (const method of ['get', 'getAll', 'openCursor']) {
      const native = IDBObjectStore.prototype[method]
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name === 'projects') reads.push([method, args[0]])
        return native.apply(this, args)
      }
    }
    const load = async () => {
      reads.length = 0
      const start = performance.now()
      const state = await m.startupLocalCache(new m.EditorProjectStore(), new m.ProjectAssetStore())
      requireTrue(state.restored.id === 'p5' && reads.length === 1 && reads[0][0] === 'get' && reads[0][1] === 'p5', 'draft startup performed extra full reads')
      return { fullProjectReads: reads.length, elapsedMs: elapsed(start) }
    }
    out.drafts = { count, payloadBytesEach: 32768, migrated: await load(), warm: await load() }
    // Compare all returned objects (including order) with the linear production reference.
    const loops = Array.from({ length: 50000 }, (_, i) => ({
      objectId: i, startTime: i * 11, endTime: i * 11 + (i % 137 === 0 ? 2100 : 11 + i % 177),
    }))
    const seeks = Array.from({ length: 1000 }, (_, i) => (i * 18433) % 570000 - 100)
    started = performance.now()
    const index = new m.SlideLoopIndex(loops)
    const buildMs = elapsed(started)
    started = performance.now()
    const hits = seeks.map(t => index.intersecting(t, t + 240))
    const indexedMs = elapsed(started)
    started = performance.now()
    const reference = seeks.map(t => m.plannedSlideLoops(loops, t, t + 240))
    const linearMs = elapsed(started)
    requireTrue(hits.every((rows, i) => rows.length === reference[i].length && rows.every((row, j) => row === reference[i][j])), 'loop index differs from linear output')
    out.loops = { records: loops.length, seeks: seeks.length, buildMs, indexedMs, linearMs }
    const red = Array.from({ length: 10000 }, (_, i) => ({ time: i * 137, beatLength: 420 + i % 127 }))
    const times = Array.from({ length: 4000 }, (_, i) => (i * 54881) % 1500000 - 100)
    started = performance.now()
    const actual = times.map(t => m.snapTimeToGridLine(t, red, 12))
    const binaryMs = elapsed(started)
    started = performance.now()
    const expected = times.map(t => {
      let current = red[0]
      for (const line of red) { if (line.time > t) break; current = line }
      return current.time + Math.round((t - current.time) / (current.beatLength / 12)) * (current.beatLength / 12)
    })
    out.snap = { redLines: red.length, lookups: times.length, binaryMs, linearMs: elapsed(started) }
    requireTrue(expected.every((value, i) => value === actual[i]), 'snap result mismatch')
    return out
  })
  console.log(JSON.stringify(results))
} finally {
  await browser.close()
}
