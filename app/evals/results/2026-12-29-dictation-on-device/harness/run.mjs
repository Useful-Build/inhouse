// One command: serves the page, drives the installed Chrome through every setup, prints the scores, stops everything.
import http from 'node:http'; import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'; import { extname, join, normalize } from 'node:path'; import { stripTypeScriptTypes } from 'node:module'; import { homedir } from 'node:os'; import { chromium } from '../../app/node_modules/playwright/index.mjs'
import { report } from './score.mjs'
const [ORT, STT] = process.argv.slice(2); const HERE = import.meta.dirname, CACHE = join(homedir(), '.cache/dict-nano')
const MOUNTS = [['/ort/', ORT], ['/model/', CACHE], ['/clips/', join(STT, 'clips')], ['/src/', join(HERE, '../../app/src/dictation')], ['/loose/', HERE], ['/', HERE]]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.ts': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' }
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]), [m, dir] = MOUNTS.find(([p]) => url.startsWith(p)), file = normalize(join(dir, url.slice(m.length) || 'index.html'))
  const h = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Content-Security-Policy': `default-src 'self'; script-src 'self' ${m === '/loose/' ? "'unsafe-eval'" : "'wasm-unsafe-eval'"}` }
  try { if (!file.startsWith(dir)) throw 0; const size = statSync(file).size
    if (extname(file) === '.ts') { res.writeHead(200, h); res.end(stripTypeScriptTypes(readFileSync(file, 'utf8'))) } else { res.writeHead(200, { ...h, 'Content-Length': size }); createReadStream(file).pipe(res) } } catch { res.writeHead(404, h).end() }
})
await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`
const rows = JSON.parse(readFileSync(join(STT, 'out/whisper.json'))).rows; const clip = r => ({ file: r.file, urls: [`/clips/${r.file}`] })
const aura = rows.filter(r => r.set === 'ecommerce').map(clip), real = rows.filter(r => r.set !== 'ecommerce').map(clip)
const speed = [5, 10, 20, 30, 60].map(s => ({ file: `speed-${s}s`, seconds: s, urls: real.slice(0, 12).flatMap(c => c.urls) }))
const SETUPS = [
  ['whisperian, WASM 4 threads', { gpu: false, threads: 4, set: 'whisperian', clips: [...speed, ...aura] }], ['ryusei, WASM 4 threads', { gpu: false, threads: 4, set: 'ryusei', clips: [...speed, ...aura] }],
  ['whisperian, WebGPU encoder', { gpu: true, threads: 1, set: 'whisperian', clips: [...speed, ...aura, ...real] }], ['ryusei, WebGPU encoder', { gpu: true, threads: 1, set: 'ryusei', clips: [...speed, ...aura, ...real] }],
  ['whisperian, WASM 1 thread', { gpu: false, threads: 1, set: 'whisperian', clips: speed }], ['ryusei, WASM 1 thread', { gpu: false, threads: 1, set: 'ryusei', clips: speed }],
]
const results = {}; const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const [name, job] of SETUPS) {
    const run = async path => { const page = await browser.newPage(); page.on('pageerror', e => console.error('page error', e.message)); try { await page.goto(base); return await page.evaluate(([p, j]) => window.runSetup(p, j), [path, job]) } catch (e) { return { clips: [], failed: String(e) } } finally { await page.close() } }
    console.error(new Date().toISOString(), name); results[name] = await run('/worker.js')
    if (job.gpu && results[name].clips.length === 0) results[`${name}, unsafe-eval in its worker`] = await run('/loose/worker.js')
    writeFileSync(join(HERE, 'results.json'), JSON.stringify(results, null, 1))
  }
} finally { await browser.close(); server.close(); server.closeAllConnections() }
const text = report(results, rows); writeFileSync(join(HERE, 'summary.txt'), text); console.log(text)
