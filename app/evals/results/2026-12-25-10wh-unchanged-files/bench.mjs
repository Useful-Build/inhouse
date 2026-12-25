// The restore before each message's model call, main's runner against this branch's, on a fake Worker that applies the
// real one's rules (server/egress/files.ts) after a set round trip. Run with Node 26 from app/:
//   node evals/results/2026-12-25-10wh-unchanged-files/bench.mjs <main's app dir> <this app dir> <grid|big|bad> > <out>.jsonl
// `big` hashes large files, so run it as `taskpolicy -b node ...` too (macOS: efficiency cores, a stand-in for a small CPU).
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [beforeApp, afterApp, part] = process.argv.slice(2)
const load = async (app) => (await import(pathToFileURL(join(app, 'runner/src/files/files.ts')).href)).createFiles
const sides = { before: await load(beforeApp), after: await load(afterApp) }
const caps = { maxFileBytes: 52_428_800, maxFilesPerTurn: 50, maxRestoreBytes: 262_144_000, allowedTypes: [] }
const RUNS = 5
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (b) => createHash('sha256').update(b).digest('hex')
const captured = (type) => type !== 'application/pdf'

const TYPES = { pdf: 'application/pdf', csv: 'text/csv', png: 'image/png' }
const file = (kind, bytes) => {
  const body = kind === 'csv' ? Buffer.from(randomBytes(bytes / 2).toString('hex')) : randomBytes(bytes)
  return { body, type: TYPES[kind], sha: sha(body) }
}
/** `pdf`: every file a PDF. `mixed`: half PDFs, a quarter each CSVs and PNGs. */
const chat = (n, mix, bytes = 100_000) =>
  new Map(Array.from({ length: n }, (_, i) => {
    const kind = mix === 'pdf' ? 'pdf' : ['pdf', 'csv', 'pdf', 'png'][i % 4]
    return [`outputs/f${i}.${kind}`, file(kind, bytes)]
  }))

/** The Worker: `lists` is whether it names hashes when asked (this branch's); `cut` drops the nth request. */
function worker(store, { rtt, lists = true, cut = 0 }) {
  const n = { requests: 0, listBytes: 0, down: 0 }
  const fetch = async (url, init) => {
    n.requests++
    await sleep(rtt)
    if (n.requests === cut) throw new TypeError('fetch failed')
    const path = decodeURIComponent(new URL(url).pathname).slice('/files/'.length)
    const h = init.headers ?? {}
    if (path === '') {
      const asked = lists && h['x-inhouse-probe'] === '1'
      const text = JSON.stringify({ files: [...store].map(([p, f]) => ({ path: p, bytes: f.body.length, ...(asked && !captured(f.type) ? { sha256: f.sha } : {}) })) })
      n.listBytes = text.length
      return new Response(text)
    }
    const f = store.get(path)
    if (f === undefined) return new Response('{}', { status: 404 })
    if (h['x-inhouse-sha256'] === f.sha && !f.type.startsWith('text/')) return new Response(null, { status: 304 })
    if (h['x-inhouse-probe'] === '1') return new Response(null, { status: 204 })
    n.down += f.body.length
    return new Response(f.body)
  }
  return { n, fetch }
}

const same = (cwd, store) => readdirSync(join(cwd, 'outputs')).length === store.size && [...store].every(([p, f]) => readFileSync(join(cwd, p)).equals(f.body))
async function restore(side, cwd, store, net) {
  const w = worker(store, net)
  const t = performance.now()
  let result
  try {
    result = await sides[side]({ fetch: w.fetch, proxyUrl: 'http://127.0.0.1:1', cwd, caps, log: () => {} }).restore()
  } catch (e) {
    result = { error: e.message }
  }
  return { ms: performance.now() - t, ...w.n, result, same: same(cwd, store) }
}
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return { median: Math.round(s[Math.floor(s.length / 2)]), min: Math.round(s[0]), max: Math.round(s.at(-1)) }
}
const print = (row) => console.log(JSON.stringify(row))

/** `RUNS` runs a side, alternating, each side on its own work folder. */
async function compare(name, store, net, kept = true) {
  const dirs = { before: mkdtempSync(join(tmpdir(), 'uf-')), after: mkdtempSync(join(tmpdir(), 'uf-')) }
  if (kept) for (const s of ['before', 'after']) await restore(s, dirs[s], store, { rtt: 0 })
  const got = { before: [], after: [] }
  for (let i = 0; i < RUNS; i++)
    for (const s of ['before', 'after']) {
      if (!kept) rmSync(join(dirs[s], 'outputs'), { recursive: true, force: true })
      got[s].push(await restore(s, dirs[s], store, net))
    }
  const row = { ...name, kept }
  for (const s of ['before', 'after']) {
    const { requests, listBytes, down } = got[s][0]
    if (got[s].some((r) => !r.same || r.requests !== requests || r.result.leftOut.length > 0)) throw new Error(`${s}: a run differed`)
    row[s] = { requests, listBytes, down, ms: stats(got[s].map((r) => r.ms)) }
    rmSync(dirs[s], { recursive: true })
  }
  print(row)
}

if (part === 'grid') {
  for (const mix of ['pdf', 'mixed']) for (const files of [0, 1, 10, 16, 64]) {
    const store = chat(files, mix)
    for (const rtt of [50, 100, 400]) await compare({ mix, files, rtt }, store, { rtt })
    await compare({ mix, files, rtt: 50 }, store, { rtt: 50 }, false)
  }
} else if (part === 'big') {
  for (const [files, mib] of [[1, 10], [1, 50], [4, 50]]) await compare({ mix: 'pdf', files, mib, rtt: 50 }, chat(files, 'pdf', mib * 1_048_576), { rtt: 50 })
} else if (part === 'bad') {
  // One side at a time on the same steps: what is asked for, what the run says and whether the disk ends as the chat is.
  const step = async (name, change, net = { rtt: 0 }) => {
    const row = { case: name }
    for (const s of ['before', 'after']) {
      const cwd = mkdtempSync(join(tmpdir(), 'uf-'))
      const store = chat(10, 'pdf', 10_000)
      await restore(s, cwd, store, { rtt: 0 })
      change(cwd, store)
      const r = await restore(s, cwd, store, net)
      const next = await restore(s, cwd, store, { rtt: 0 })
      row[s] = { requests: r.requests, error: r.result.error, event: r.result.event, same: r.same, sameNextRun: next.same }
      rmSync(cwd, { recursive: true })
    }
    print(row)
  }
  const f0 = 'outputs/f0.pdf'
  await step('nothing changed', () => {})
  await step('this Worker without the listed hashes', () => {}, { rtt: 0, lists: false })
  await step('edited on disk, same size', (cwd) => writeFileSync(join(cwd, f0), randomBytes(10_000)))
  await step('deleted on disk', (cwd) => unlinkSync(join(cwd, f0)))
  await step('swapped for a symlink to the same bytes', (cwd, store) => {
    unlinkSync(join(cwd, f0))
    writeFileSync(join(cwd, 'copy.pdf'), store.get(f0).body)
    symlinkSync(join(cwd, 'copy.pdf'), join(cwd, f0))
  })
  await step('replaced in the chat, same size', (_, store) => store.set(f0, file('pdf', 10_000)))
  await step('deleted in the chat', (_, store) => store.delete(f0))
  await step('the listing dropped', () => {}, { rtt: 0, cut: 1 })
  await step('the second request dropped', () => {}, { rtt: 0, cut: 2 })
} else throw new Error('the part: grid, big or bad')
