// The local half of the 2026-12-10 page regressions check (the write-up beside this folder): S7 (a 500-message chat opened
// from the sidebar, then every earlier page) and S8 (a first load in a new browser context) on the local test build, where
// nothing is far from anything, so a difference is the code's. Run from app/ on a test build of the commit to measure:
//   npm run build:product-test
//   OUT=<file prefix> RUNS=8 E2E_TEST_BUILD_PORT=8797 node e2e/support/test-build/serve.ts -- node evals/results/2026-12-10-speed-page-regressions-local/measure.ts
// (on the Mac through ~/.agents/tools/heavy-lock.sh). It builds the chat by writing 500 stored messages straight into the
// local database (25 turns of a question and 19 text blocks, as the bench's `speed-long-answer` stores them), then writes
// `<OUT>.json`: per run, the marks, the /api requests of each phase, each earlier page timed in the page (click to rows
// painted, as the bench's S7 does since 2026-12-10), the page reads' resource timing and the main thread's time per phase
// (Chrome's Performance.getMetrics). Local only: invented text, no person's data.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { appOrigin, signIn } from '../../../e2e/support/test-build/issuer.ts'

const OUT = process.env.OUT
if (!OUT) throw new Error('Set OUT to the result file prefix.')
const RUNS = Number(process.env.RUNS ?? 8)
const origin = appOrigin()
const headers = await signIn('seed-subject-dana')
const browser = await chromium.launch()

// The chat: made through the API (so it is the person's), its messages written into the local D1.
const api = (await browser.newContext({ extraHTTPHeaders: headers })).request
const me = (await (await api.get(`${origin}/api/me`)).json()) as { memberId: string }
const id = `e2e-${randomUUID().replaceAll('-', '').slice(0, 20)}`
const title = `Local bench ${id.slice(4, 12)}`
const made = await api.post(`${origin}/api/chats`, { headers: { Origin: origin }, data: { id, title } })
if (!made.ok()) throw new Error(`making the chat answered ${made.status()}`)
const r22 = () => randomUUID().replaceAll('-', '').slice(0, 22)
const block = 'A line of the long answer with some **bold** words and a [link](https://example.test) to read. '.repeat(4)
const rows: string[] = []
let pos = 0
for (let t = 0; t < 25; t++) {
  const turn = `t_${r22()}`
  const run = `r_${r22()}`
  const at = 1_000_000 + t * 1000
  rows.push(`('${turn}.u','${id}','${run}','${turn}',${pos++},'user','${me.memberId}','scenario:speed-long-answer a line for the bench',NULL,NULL,NULL,${at})`)
  for (let i = 0; i < 19; i++) rows.push(`('${turn}.${i}','${id}','${run}','${turn}',${pos++},'agent',NULL,'${block}','${JSON.stringify({ type: 'text', text: block })}','{}','sonnet',${at + i + 1})`)
}
const sql = `${rows.map(r => `INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, part_json, extra_json, model, at_ms) VALUES ${r};`).join('\n')}\nUPDATE chats SET last_at_ms = 9999999999999 WHERE id = '${id}';\n`
writeFileSync(`${OUT}.sql`, sql)
execFileSync('npx', ['wrangler', 'd1', 'execute', 'inhouse-test', '--local', '--persist-to', '.wrangler/test-build', '--config', 'dist-product-test/inhouse_product/wrangler.json', '--file', `${OUT}.sql`, '-y'], { stdio: 'ignore' })

const marks = (page: Page) => page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark').filter(m => m.name.startsWith('ih:')).map(m => [m.name.slice(3), m.startTime])))
const hasMark = (page: Page, name: string) => page.waitForFunction(n => performance.getEntriesByName(`ih:${n}`).length > 0, name, { timeout: 60_000 })

/** The bench's S7 page timing: the button's click to the first frame painted with more rows than `had`, on the page's clock. */
async function earlierPage(page: Page, more: Locator, had: number): Promise<number> {
  await more.evaluate((button, h) => {
    const t = { clicked: -1, painted: -1 }
    ;(window as unknown as { __earlier: typeof t }).__earlier = t
    button.addEventListener('click', () => { t.clicked = performance.now() }, { capture: true, once: true })
    const grew = new MutationObserver(() => {
      if (document.querySelectorAll('[data-chat-msg]').length <= h) return
      grew.disconnect()
      // A task after the next frame, as the app's `painted` marks wait (a message, not a timer).
      const after = new MessageChannel()
      after.port1.onmessage = () => { t.painted = performance.now() }
      requestAnimationFrame(() => after.port2.postMessage(null))
    })
    grew.observe(document.body, { childList: true, subtree: true })
  }, had)
  await more.click()
  const took = await page.waitForFunction(() => {
    const t = (window as unknown as { __earlier?: { clicked: number; painted: number } }).__earlier
    return t !== undefined && t.clicked >= 0 && t.painted >= 0 ? t.painted - t.clicked : null
  }, undefined, { timeout: 60_000 })
  return (await took.jsonValue()) as number
}

/** The newest read of the chat's page in resource timing, request to last byte. */
const readMs = (page: Page, earlier: boolean) => page.evaluate(([chat, older]) => {
  const e = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter(r => { const u = new URL(r.name); return u.pathname === `/api/chats/${chat}` && u.searchParams.has('cursor') === older }).at(-1)
  return e === undefined ? null : Math.round(e.responseEnd - e.startTime)
}, [id, earlier] as const)

const out: Record<string, unknown>[] = []
for (let i = 0; i < RUNS; i++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: headers })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const cpu = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics')
    const get = (n: string) => (metrics.find(x => x.name === n)?.value ?? Number.NaN) * 1000
    return { script: get('ScriptDuration'), task: get('TaskDuration') }
  }
  const spent = (a: { script: number; task: number }, b: { script: number; task: number }) => ({ script: Math.round(b.script - a.script), task: Math.round(b.task - a.task) })
  const asked: string[] = []
  page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) asked.push(`${r.method()} ${u.pathname}${u.search}`) })

  const c0 = await cpu()
  await page.goto(`${origin}/#/today`)
  await hasMark(page, 'app-ready')
  const load = await marks(page)
  const c1 = await cpu()
  const loadAsked = asked.splice(0)

  await page.getByRole('group', { name: 'Recent chats' }).getByText(title, { exact: true }).click()
  await hasMark(page, 'chat-painted')
  const m = await marks(page)
  const c2 = await cpu()
  const openRead = await readMs(page, false)
  const openAsked = asked.splice(0)

  const more = page.getByRole('button', { name: 'Show earlier messages' })
  const pages: { ms: number; read: number | null; asked: string[] }[] = []
  while (await more.isVisible()) {
    const ms = await earlierPage(page, more, await page.locator('[data-chat-msg]').count())
    pages.push({ ms: Math.round(ms), read: await readMs(page, true), asked: asked.splice(0) })
  }
  const c3 = await cpu()
  out.push({
    app_shell_ms: Math.round(load['app-shell']!), app_ready_ms: Math.round(load['app-ready']!), load_requests: loadAsked,
    open_to_painted_ms: Math.round(m['chat-painted']! - m['chat-open']!), open_read_ms: openRead, open_requests: openAsked,
    earlier_page_ms: pages.map(p => p.ms), earlier_read_ms: pages.map(p => p.read), earlier_requests: pages.map(p => p.asked),
    cpu_ms: { load: spent(c0, c1), open: spent(c1, c2), earlier: spent(c2, c3) },
  })
  await context.close()
}
await browser.close()
writeFileSync(`${OUT}.json`, `${JSON.stringify(out, null, 1)}\n`)
console.log(`measured ${RUNS} runs into ${OUT}.json`)
