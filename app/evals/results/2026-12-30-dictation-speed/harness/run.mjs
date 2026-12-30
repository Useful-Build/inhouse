// Dictation speed on the real path, in one command. It builds a small page round the app's own dictation code, serves it,
// drives the installed Chrome through every part, writes ../raw/<out>.json after each one, prints the summary and stops
// everything. Run it through the heavy lock.
//
//   node run.mjs --model <folder of the model files> --clips <folder holding aura/ and real/> --out <name>
//     --code before=<commit>,now=worktree   the sides to compare, taking turns (default: now=worktree). A setting in
//                                           pieces.ts can be tried on one: long=<commit>:MIN_CLAUSE=400
//     --only stages,live,texts              the parts to run (default: all)
//     --rounds 3                            how often each part repeats
//     --whole                               also hears the long clips whole, to compare (the texts never change)
//     --check                               only checks the inputs: no build, server or browser
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { DICTATION_MODEL_FILES } from '../../../../shared/dictation/model.ts'
import { LIVE, LONG, ONE_THREAD, SHORT, STAGES } from './clips.mjs'
import { summary } from './summary.mjs'

const HERE = import.meta.dirname
const APP = resolve(HERE, '../../../..')
const { values: opts } = parseArgs({
  options: {
    model: { type: 'string' }, clips: { type: 'string' }, out: { type: 'string' }, code: { type: 'string', default: 'now=worktree' },
    only: { type: 'string', default: 'stages,live,texts' }, rounds: { type: 'string', default: '3' }, whole: { type: 'boolean', default: false }, check: { type: 'boolean', default: false },
  },
})
if (!opts.model || !opts.clips || !opts.out) throw new Error('Needs --model, --clips and --out.')
if (!/^[a-z0-9-]+$/.test(opts.out)) throw new Error('--out is a plain name, like before.')
const only = new Set(opts.only.split(','))
const rounds = Number(opts.rounds)
const sides = opts.code.split(',').map(s => {
  const [, label, ref, , name, value] = /^(\w+)=(\w+)(:(\w+)=(\w+))?$/.exec(s) ?? []
  if (!label || (name && ref === 'worktree')) throw new Error(`Can't read the side ${s}`)
  return { label, ref, name, value }
})

const modelFile = name => join(opts.model, DICTATION_MODEL_FILES[name].source)
for (const [name, file] of Object.entries(DICTATION_MODEL_FILES)) if (statSync(modelFile(name)).size !== file.bytes) throw new Error(`${name} is not the file the app downloads`)
for (const clip of [...STAGES, ...LIVE, ...ONE_THREAD, ...SHORT, ...LONG]) for (const file of clip.files) statSync(join(opts.clips, file))
console.error(`Inputs are fine: ${SHORT.length} short and ${LONG.length} long clips for accuracy.`)
if (opts.check) process.exit(0)

const WORK = join(APP, '../verify/dictation-speed', opts.out)
rmSync(WORK, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })
symlinkSync(join(APP, 'node_modules'), join(WORK, 'node_modules'))
const { build } = await import('vite')
for (const side of sides) {
  let code = APP
  if (side.ref !== 'worktree') {
    code = join(WORK, `code-${side.label}`)
    mkdirSync(code)
    execFileSync('tar', ['-x', '-f', '-', '-C', code], { input: execFileSync('git', ['archive', `${side.ref}:app`, 'src/dictation', 'src/lib', 'shared/dictation'], { cwd: join(APP, '..'), maxBuffer: 1 << 28 }) })
    if (side.name) {
      const file = join(code, 'src/dictation/pieces.ts')
      const text = readFileSync(file, 'utf8')
      const line = new RegExp(`^const ${side.name} = .*$`, 'm')
      if (!line.test(text)) throw new Error(`pieces.ts has no setting ${side.name}`)
      writeFileSync(file, text.replace(line, `const ${side.name} = ${side.value}`))
    }
  }
  await build({
    configFile: false, root: HERE, base: `/${side.label}/`, logLevel: 'warn', resolve: { alias: { '@code': code } },
    build: { outDir: join(WORK, 'site', side.label), emptyOutDir: true, assetsInlineLimit: 0, rollupOptions: { input: [join(HERE, 'index.html'), join(HERE, 'one.html')] } },
  })
}

/** How many cores everything but this run is using. */
function othersBusy() {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,%cpu='], { encoding: 'utf8' }).trim().split('\n').map(l => l.trim().split(/\s+/).map(Number))
  const ours = new Set([process.pid])
  for (let size = 0; size !== ours.size;) { size = ours.size; for (const [pid, parent] of rows) if (ours.has(parent)) ours.add(pid) }
  return rows.reduce((sum, [pid, , cpu]) => sum + (ours.has(pid) ? 0 : cpu), 0) / 100
}
/** The clock means nothing while other builds or test runs share the cores: every timed part waits for them to end. */
const QUIET = 1.5
async function quiet() {
  for (let waited = 0; ; waited += 10) {
    const busy = othersBusy()
    if (busy <= QUIET) return
    if (waited >= 900) throw new Error(`Other programs still use ${busy.toFixed(1)} cores after 15 minutes.`)
    if (waited % 60 === 0) console.error(`  waiting for a quiet machine: other programs use ${busy.toFixed(1)} cores`)
    await new Promise(done => setTimeout(done, 10_000))
  }
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' }
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const name = path.replace('/api/dictation/model/', '')
  const [root, file] = Object.hasOwn(DICTATION_MODEL_FILES, name) ? [opts.model, modelFile(name)]
    : path.startsWith('/clips/') ? [opts.clips, join(opts.clips, path.slice('/clips/'.length))] : [join(WORK, 'site'), join(WORK, 'site', path)]
  if (!resolve(file).startsWith(resolve(root) + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return }
  // one.html is a browser without isolation (Firefox and Safari today), so the app runs its model on one thread there.
  const isolated = path.endsWith('/one.html') ? {} : { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
  res.writeHead(200, { ...isolated, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size })
  createReadStream(file).pipe(res)
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`

const RAW = join(HERE, '../raw')
mkdirSync(RAW, { recursive: true })
const machine = execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string', 'hw.ncpu'], { encoding: 'utf8' }).trim().split('\n')
const results = { at: new Date().toISOString(), machine, sides: sides.map(s => ({ ...s, commit: execFileSync('git', ['rev-parse', s.ref === 'worktree' ? 'HEAD' : s.ref], { cwd: APP, encoding: 'utf8' }).trim() })), busy: [], stages: [], live: [], texts: [], console: [], errors: [] }
const save = () => writeFileSync(join(RAW, `${opts.out}.json`), `${JSON.stringify(results, null, 1)}\n`)

const { chromium } = await import('playwright')
const profile = mkdtempSync(join(tmpdir(), 'dictation-speed-'))
let browser
/** Opens a fresh page, runs `job` in it and closes it. A part that fails is written down, and the run goes on. */
async function onPage(what, path, job, timed = true) {
  console.error(`${new Date().toISOString().slice(11, 19)} ${what}`)
  if (timed) await quiet()
  const cores = [othersBusy()]
  // Sampled while it runs too, so a build that started halfway shows in the results.
  const watch = setInterval(() => cores.push(othersBusy()), 5000)
  const page = await browser.newPage()
  page.on('pageerror', e => results.errors.push({ what, error: `page: ${e.message}` }))
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') results.console.push({ what, text: m.text() }) })
  try {
    await page.goto(base + path)
    await page.waitForFunction(() => window.harness !== undefined)
    await job(page)
  } catch (e) {
    console.error(`  FAILED: ${e.message}`)
    results.errors.push({ what, error: String(e.message) })
  } finally {
    clearInterval(watch)
    await page.close()
    results.busy.push({ what, cores: cores.map(c => Math.round(c * 10) / 10) })
    save()
  }
}
const bench = (page, job) => page.evaluate(j => window.harness.bench(j), job)

try {
  browser = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] })
  results.browser = browser.browser()?.version()
  const last = sides.at(-1)
  if (only.has('stages')) {
    for (const [setup, job] of [['wasm, 4 threads', { threads: 4 }], ['wasm, 1 thread', { threads: 1 }], ['webgpu encoder, 4-thread decoder', { threads: 4, gpu: true }]]) {
      await onPage(`stages: ${setup}`, `/${last.label}/index.html`, async page => {
        results.stages.push({ setup, ...await bench(page, { ...job, stages: STAGES, rounds }) })
      })
    }
  }
  if (only.has('live')) {
    await onPage('set up', `/${last.label}/index.html`, async page => { results.setUp = await page.evaluate(() => window.harness.setUp()) }, false)
    const session = (side, round, threads, clips) => onPage(`live: ${side.label}, round ${round + 1}, ${threads} thread${threads > 1 ? 's' : ''}`, `/${side.label}/${threads > 1 ? 'index' : 'one'}.html`, async page => {
      for (const [i, clip] of clips.entries()) {
        const row = await page.evaluate(c => window.harness.dictate(c), clip)
        if (row.isolated !== threads > 1) throw new Error('The page has the wrong number of threads')
        // The first dictation after a page load is the cold one.
        results.live.push({ side: side.label, others: othersBusy(), round, threads, cold: i === 0, clip: clip.name, kind: clip.kind, ...row })
        console.error(`  ${i === 0 ? 'cold' : 'warm'} ${clip.name}, Stop ${clip.lag} s after the last word: ${Math.round(row.ms)} ms`)
      }
    })
    for (let round = 0; round < rounds; round++) {
      for (const side of round % 2 ? sides.toReversed() : sides) await session(side, round, 4, LIVE.filter(c => c.round === round % 3))
    }
    for (let round = 0; round < rounds; round++) {
      for (const side of round % 2 ? sides.toReversed() : sides) await session(side, round, 1, ONE_THREAD)
    }
  }
  if (only.has('texts')) {
    let known = {}
    for (const side of sides) {
      await onPage(`texts: ${side.label}`, `/${side.label}/index.html`, async page => {
        const out = await bench(page, { threads: 4, known, texts: [...SHORT, ...LONG, ...(opts.whole ? LONG.map(c => ({ ...c, whole: true })) : [])] })
        known = out.known
        results.texts.push({ side: side.label, rows: out.texts })
      }, false)
    }
  }
} finally {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  rmSync(profile, { recursive: true, force: true })
  save()
}
const text = await summary(results)
writeFileSync(join(RAW, `${opts.out}.txt`), text)
console.log(text)
if (results.errors.length > 0) process.exitCode = 1
