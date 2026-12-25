// What a chat thread redraws and parses, over the demo client in jsdom (the write-up beside this folder). From app/:
//   [TURNS=25] OUT=<file.jsonl> npx vitest run --config evals/results/2026-12-25-10wh-finished-answers/vitest.config.mjs
// Appends one JSON line per scenario. For main's side, check out main's src/screens/chat/Parts.tsx and
// src/screens/chat/markdown/renderer.tsx first. Invented text only.
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Profiler, act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const counts = vi.hoisted(() => ({ thread: 0, rows: 0, texts: 0, parses: 0 }))
vi.mock('../../../src/ui/agent/row-window', async load => {
  const a = await load()
  return { ...a, useRowWindow: (...x) => { counts.thread++; return a.useRowWindow(...x) } }
})
vi.mock('../../../src/ui/agent/thread', async load => {
  const a = await load()
  const { createElement } = await import('react')
  return { ...a, ThreadRow: p => { counts.rows++; return createElement(a.ThreadRow, p) } }
})
// Called once by each draw of a text part.
vi.mock('../../../src/screens/chat/reveal', async load => {
  const a = await load()
  return { ...a, useRevealed: (...x) => { counts.texts++; return a.useRevealed(...x) } }
})
// The last step of every parse of a text.
vi.mock('../../../src/screens/chat/markdown/plugins', async load => {
  const a = await load()
  return { ...a, rehypeNumberBlocks: o => { const step = a.rehypeNumberBlocks(o); return tree => { counts.parses++; return step(tree) } } }
})

const kept = new Map()
vi.stubGlobal('localStorage', { getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) }, removeItem: k => { kept.delete(k) } })
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollTo = () => undefined
Element.prototype.scrollBy = () => undefined
Element.prototype.scrollIntoView = () => undefined
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { agent, demo } = await import('../../../src/agent')
const { SESSION } = await import('../../../src/agent/mock-data')
const { useUi } = await import('../../../src/state/store')
const { liveWords } = await import('../../../src/state/live-words')
const { preloadMarkdown } = await import('../../../src/screens/chat/markdown')
const { clearRevealed } = await import('../../../src/screens/chat/reveal')
const { TooltipProvider } = await import('../../../src/components/ui/tooltip')
const { Chats } = await import('../../../src/screens/Chats')
await agent.preload()
await preloadMarkdown()

const AT = Date.parse('2026-12-25T10:00:00Z')
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1]
const round = n => Math.round(n * 10) / 10
const answer = i => `Net sales came to **$${12000 + i}**, up 8% on the week before. Most of it is the *Harbor Tote*.\n\n- **Harbor Tote**: ${40 + i} sold, 12 left\n- **Field Jacket**: 18 sold, 95 left\n\n| Product | Sold | Left |\n|---|---:|---:|\n| Harbor Tote | ${40 + i} | 12 |\n| Field Jacket | 18 | 95 |\n\nReorder the tote first: the supplier needs 21 days, so waiting past Friday means about two weeks out of stock.\n\n${'The rest of the range held steady and nothing else needs a decision this week. '.repeat(6)}`
const turns = (n, from = 0) => Array.from({ length: n }, (_, j) => j + from).flatMap(i => [
  { id: `q${i}`, role: 'user', text: `Question ${i}` },
  { id: `a${i}`, role: 'agent', part: { type: 'text', text: answer(i) }, trace: 'generic', model: 'sonnet', at: { iso: new Date(AT).toISOString(), ms: AT } },
])
const since = c => Object.fromEntries(Object.keys(counts).map(k => [k, counts[k] - c[k]]))
const out = line => appendFileSync(process.env.OUT, `${JSON.stringify(line)}\n`)

let react = 0
async function open(messages) {
  vi.useFakeTimers({ now: AT, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  demo.reset()
  kept.clear()
  clearRevealed()
  liveWords.clear()
  useUi.setState({ page: 'chats', fresh: true, chatDraft: '', feedback: {}, hidden: {}, extras: messages })
  const host = document.createElement('main')
  host.id = 'main'
  document.body.append(host)
  const root = createRoot(host)
  const c = { ...counts }
  react = 0
  await act(async () => root.render(h(TooltipProvider, null, h(Profiler, { id: 'chats', onRender: (_i, _p, ms) => { react += ms } }, h(Chats)))))
  // React's ids and the demo's (they hold the tab's random session) are masked. Words, elements, classes and links must match.
  const html = () => createHash('sha1').update(host.querySelector('[role="log"]').innerHTML.replaceAll(SESSION, '#').replace(/_r_\w+_|radix-[\w:-]+|\blocal-k\w+/g, '#').replace(/\b[a-z]+_[A-Za-z0-9_-]{16,}/g, '#')).digest('hex').slice(0, 12)
  const close = async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() }
  return { opened: { react: round(react), ...since(c) }, host, html, close }
}
/** The process's own CPU time (ms) in `f`: it holds steady while other jobs share the machine, unlike React's clock. */
async function cpuOf(f) {
  const from = process.cpuUsage()
  await act(f)
  const { user, system } = process.cpuUsage(from)
  return (user + system) / 1000
}
/** `f` run 15 times: the counts of one, the medians of React's time and the CPU's, and React's worst. */
async function each(f) {
  const ms = [], cpu = [], c = { ...counts }
  for (let i = 0; i < 15; i++) { react = 0; cpu.push(await cpuOf(async () => f(i))); ms.push(react) }
  return { ...Object.fromEntries(Object.entries(since(c)).map(([k, n]) => [k, round(n / 15)])), react: round(median(ms)), worst: round(Math.max(...ms)), cpu: round(median(cpu)) }
}
const redraw = () => each(i => useUi.setState({ feedback: { [`x${i}`]: 'up' } }))
/** One demo answer over the open chat, 30 s of the page's clock in 50 ms windows. `at`: what happens at a window. */
async function ask(page, at = () => {}) {
  const c = { ...counts }, windows = [], frames = createHash('sha1')
  let shown = ''
  let cpu = 0
  react = 0
  void useUi.getState().ask("Give me the query for last week's orders by SKU")
  for (let i = 0; i < 600; i++) {
    const before = react
    cpu += await cpuOf(async () => { at(i); await vi.advanceTimersByTimeAsync(50) })
    windows.push(react - before)
    // A window React drew nothing in shows the page it had; what it shows is hashed in order, each time it changes.
    const now = react === before ? shown : page.html()
    if (now !== shown) frames.update(shown = now)
  }
  expect(page.host.textContent, 'the answer came').toContain('SELECT')
  return { ...since(c), react: round(react), cpu: round(cpu), worst50: round(Math.max(...windows)), over50: windows.filter(w => w > 50).length, everyFrame: frames.digest('hex').slice(0, 12), html: page.html() }
}

// The first mounts pay for cold code, so one is thrown away.
test('warm', async () => { const p = await open(turns(5)); await ask(p); await p.close() })

for (const n of (process.env.TURNS ?? '1,10,25,50,100').split(',').map(Number)) {
  test(`${n} turns`, async () => {
    const p = await open(turns(n))
    out({ turns: n, what: 'open', ...p.opened, html: p.html() })
    out({ turns: n, what: 'keystroke', ...await each(i => useUi.setState({ chatDraft: 'typing a question '.slice(0, i + 1) })) })
    out({ turns: n, what: 'redraw', ...await redraw(), html: p.html() })
    await p.close()
    const q = await open(turns(n))
    out({ turns: n, what: 'answer', ...await ask(q) })
    await q.close()
  })
}

test.skipIf(process.env.TURNS)('older pages', async () => {
  const p = await open(turns(25, 125))
  for (let from = 100; from >= 0; from -= 25) {
    const c = { ...counts }
    react = 0
    await act(async () => useUi.setState(s => ({ extras: [...turns(25, from), ...s.extras] })))
    out({ turns: 150 - from, what: 'page', ...since(c), react: round(react), html: p.html() })
  }
  out({ turns: 150, what: 'redraw', ...await redraw(), html: p.html() })
  await p.close()
})

test.skipIf(process.env.TURNS)('dropped mid-answer', async () => {
  const p = await open(turns(25))
  const attach = agent.attach.bind(agent)
  let run = null
  vi.spyOn(agent, 'attach').mockImplementation((runId, onFrame, from, refused, onLive) => {
    run = { runId, refused, onLive, seq: from ?? 0, onFrame: f => { run.seq = f.seq; onFrame(f) } }
    run.off = attach(runId, run.onFrame, from, refused, onLive)
    return () => run.off()
  })
  // The link goes as the first words show; a second later it is back and what was missed is replayed at once.
  let cut = -1, missed = 0
  const result = await ask(p, i => {
    if (cut < 0 && p.host.querySelector('[data-live-words]') !== null) { cut = i; run.off(); agent.setLink('held') }
    if (cut < 0 || i !== cut + 20) return
    const seq = run.seq
    run.off = attach(run.runId, run.onFrame, run.seq, run.refused, run.onLive)
    missed = run.seq - seq
    agent.setLink('live')
  })
  expect(missed, 'events were missed and replayed').toBeGreaterThan(0)
  out({ turns: 25, what: 'dropped', missed, ...result })
  await p.close()
})
