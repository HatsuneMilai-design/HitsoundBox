// Run after npm run build. Set PLAYWRIGHT_MODULE when playwright is installed elsewhere.
// CHROME_BIN selects a local executable. Without it Playwright uses its bundled Chromium.
/* global window, document, requestAnimationFrame */
import { installCatalogBridge } from './catalog-browser-fixture.mjs'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const dist = process.env.CATALOG_DIST || fileURLToPath(new URL('../dist/', import.meta.url))
const origin = 'http://127.0.0.1:41810'
const groupCount = 6000
const hugeGroupSize = 4000
const pageSize = 40
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1280, height: 720 } })
  const errors = [], scripts = new Set()
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const file = path.resolve(dist, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
    if (path.relative(dist, file).startsWith('..') || !existsSync(file) || !statSync(file).isFile()) {
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    }
    if (file.endsWith('.js')) scripts.add(path.basename(file))
    return route.fulfill({ path: file })
  })
  // The real production React, CSS, native-command wrapper and pagination run in
  // Chrome. Only native command replies are synthetic. No user's files are read.
  await page.addInitScript(installCatalogBridge, { groupCount, hugeGroupSize })
  // Instrument the actual three canvas schedulers in the built EditorView. These
  // names are public JS method names; the enclosing minified class names may vary.
  await page.addInitScript(() => {
    const nativeRaf = window.requestAnimationFrame.bind(window)
    window.editorFrameCounts = {}
    window.requestAnimationFrame = callback => {
      const caller = new Error().stack?.split('\n').find(line => line.includes('.scheduleFrame') && line.includes('/assets/EditorView-'))
      if (caller) window.editorFrameCounts[caller] = (window.editorFrameCounts[caller] ?? 0) + 1
      return nativeRaf(callback)
    }
  })
  await page.addLocatorHandler(page.getByRole('dialog', { name: '使用教程' }), () => page.keyboard.press('Escape'))
  await page.goto(origin + '/?_hsb_boot=5')
  await page.waitForLoadState('networkidle')
  assert.equal(new URL(page.url()).searchParams.has('_hsb_boot'), false)
  assert.ok([...scripts].every(file => !/^(?:LocalBeatmapLibraryPage|ClientSettingsPage|EditorView|editor-engine|editor-storage)-/.test(file)))
  const initialScripts = [...scripts]
  await page.getByTestId('nav-beatmaps').click()
  const groups = page.locator('.hsb-bml-virtual-row'), rows = page.locator('.hsb-bml-diff-row')
  const list = page.locator('.hsb-bml-list')
  await groups.first().waitFor()
  // Make the second page belong to a new revision. Real UI must restart at page zero.
  await page.evaluate(() => { window.catalogRevision = 2 })
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await page.waitForFunction(() => window.catalogCalls.some(([offset,, rev]) => rev === 2 && offset === 0))
  await page.getByText('synthetic-0', { exact: true }).first().waitFor()
  await page.mouse.move(850, 650)
  await groups.first().getByRole('button', { name: '展开难度' }).press('Enter')
  await rows.first().waitFor()
  const mounted = [await rows.count()]
  const [y0, y1] = await rows.evaluateAll(els => els.slice(0, 2).map(el => el.getBoundingClientRect().top))
  assert.equal(y1 - y0, 42)
  await rows.nth(1).focus()
  await list.evaluate(el => { el.scrollTop = 90000 })
  await page.locator('[data-difficulty-index="2144"]').waitFor()
  mounted.push(await rows.count())
  assert.equal(await page.evaluate(() => document.activeElement.dataset.difficultyIndex), '1')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.dataset.difficultyIndex), '2')
  await list.evaluate((el, n) => { el.scrollTop = n * 42 - 500 }, hugeGroupSize)
  await page.locator('[data-difficulty-index="' + (hugeGroupSize - 1) + '"]').waitFor()
  mounted.push(await rows.count())
  assert.ok(Math.max(...mounted) <= 60)
  await list.evaluate(el => { el.scrollTop = 0 })
  await groups.first().getByRole('button', { name: '收起难度' }).press('Enter')
  let maxGroups = 0
  const started = performance.now()
  for (let offset = pageSize; offset < groupCount; offset += pageSize) {
    await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.waitForFunction(offset => window.catalogCalls.some(([o,, rev], index, entries) =>
      o === offset && rev === 2 && entries.slice(0, index).some(([o,, r]) => o === 0 && r === 2)), offset)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    maxGroups = Math.max(maxGroups, await groups.count())
  }
  await list.evaluate(el => { el.scrollTop = el.scrollHeight })
  await page.getByText('synthetic-' + (groupCount - 1), { exact: true }).waitFor()
  const elapsedMs = Math.round(performance.now() - started)
  const calls = await page.evaluate(() => window.catalogCalls)
  const restartedAt = calls.findIndex(([offset,, rev]) => rev === 2 && offset === 0)
  assert.ok(restartedAt > 0)
  assert.deepEqual(calls.slice(restartedAt).map(([offset]) => offset), Array.from({ length: groupCount / pageSize }, (_, i) => i * pageSize))
  assert.ok(maxGroups <= 35)
  const editorFrames = () => page.evaluate(() => Object.values(window.editorFrameCounts))
  const measureFrames = async () => {
    const before = await editorFrames()
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 350)))
    const after = await editorFrames()
    assert.equal(before.length, 3)
    assert.equal(after.length, 3)
    return after.map((count, i) => count - before[i])
  }
  await page.getByTestId('nav-editor').click()
  await page.waitForFunction(() => Object.values(window.editorFrameCounts).filter(count => count >= 2).length === 3)
  assert.equal(await page.locator('.editor-view canvas').count(), 3)
  const active = await measureFrames()
  assert.ok(active.every(count => count > 0))
  await page.getByTestId('nav-settings').click()
  await page.locator('.hsb-stage-slot[aria-hidden="true"] .editor-view').waitFor({ state: 'attached' })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const inactive = await measureFrames()
  assert.deepEqual(inactive, [0, 0, 0])
  await page.getByTestId('nav-editor').click()
  await page.locator('.hsb-stage-slot.is-active .editor-view').waitFor()
  const resumed = await measureFrames()
  assert.ok(resumed.every(count => count > 0))
  // In addition to the real route transition, send a controlled document
  // visibility transition while Chrome itself remains capable of executing rAF.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const hidden = await measureFrames()
  assert.deepEqual(hidden, [0, 0, 0])
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const visible = await measureFrames()
  assert.ok(visible.every(count => count > 0))
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ initialScripts, groupCount, hugeGroupSize, pages: groupCount / pageSize, maxGroups, mountedDifficultyRows: mounted, rowStride: y1 - y0, pinnedTab: ['1', '2'], revisionRestart: calls.slice(0, restartedAt + 1), elapsedMs, canvasRafPer350ms: { active, inactive, resumed, hidden, visible } }))
} finally {
  await browser.close()
}
