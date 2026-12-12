// A stored chat of dana's for the test-build motion scenarios (cold open, reload): made through the API, and its route 24
// read answered by the test with turns only it knows (the build runs no turns), held until the test releases it. Each
// answer carries its steps' summary, as route 24 sends it for a turn with steps, and each turn's steps (route 33) are
// answered too, held until the test releases them after the rows painted: so whatever changes when the steps land (a
// "Worked for" row popping in) lands after the rows on every run, and shows in the frames. The newest three turns hold
// the rows a chat draws late most often: an action's card (the page carries it, `cards.actions`), a diagram, and a turn
// with no steps summary (an older turn's shape). The page, the client, the store and the screen are the real ones (as
// e2e/real/chat-open-ahead.spec.ts does it).
import type { APIRequestContext, Page } from '@playwright/test'
import { createChat } from '../api/chat-kit.ts'
import { actor, call, me } from '../api/kit.ts'
import type { ActionCard } from '../../shared/contract/actions.ts'
import type { Trace } from '../../shared/contract/trace.ts'
import { stepsSummaryOf } from '../../shared/steps-summary.ts'
import { expect } from '../support/test-build/index.js'

const dana = actor('memberA')
const AT = { iso: new Date(1_800_000_000_000).toISOString(), ms: 1_800_000_000_000 }
const id22 = (kind: 't' | 'r' | 'ac', n: number) => `${kind}_${`Motion${n.toString(36)}`.padEnd(22, 'a')}`

/** Answers of the kinds a chat holds: a line, a list with bold, a table. Markdown, so its renderer has to load. */
const ANSWERS = [
  'Refunds rose 18% this week, most of them on the Ridge 30L.',
  'Three things stand out:\n\n- **Ridge 30L**: 41 refunds, most say the zip broke.\n- **Kestrel**: 12, late deliveries.\n- Everything else is flat.',
  '| Product | Refunds | Share |\n| --- | --- | --- |\n| Ridge 30L | 41 | 52% |\n| Kestrel | 12 | 15% |\n| Other | 26 | 33% |',
]

/** A turn's steps as route 33 sends them: two tool calls and the answer, so its "Worked for" row has steps to list. */
const trace = (turn: string): Trace => ({
  id: turn, title: 'Refunds this week', durationMs: 12_400, cost: { minor: 3, currency: 'USD' }, tokens: '4.1k',
  steps: [
    { label: 'Turn', kind: 'root', startMs: 0, endMs: 12_400, depth: 0, detail: '' },
    { label: 'Read orders', kind: 'tool', startMs: 400, endMs: 5_200, depth: 1, detail: 'Orders this week' },
    { label: 'Read refunds', kind: 'tool', startMs: 5_300, endMs: 9_800, depth: 1, detail: 'Refunds this week' },
    { label: 'Answer', kind: 'answer', startMs: 9_900, endMs: 12_400, depth: 1, detail: '' },
  ],
})

/** The newest turns' rows: an action's card, a diagram, and a turn with no steps summary. */
const EXTRA = 3
const ACTION = id22('ac', 0)
const DIAGRAM = 'Here is how a refund moves:\n\n```mermaid\nflowchart LR\n  A[Asked] --> B[Approved] --> C[Refunded]\n```'

/** The card the page carries for the card turn's ask part: settled, so nothing reads it again. */
const card = (askedBy: string): ActionCard => ({
  id: ACTION, rev: 3, kind: 'ask', state: 'failed', title: 'Tag 41 orders "zip-refund"', lines: ['Tag: zip-refund', 'Orders: 41'],
  tool: { accountId: 'acct_motion', label: 'Shopify' }, records: 41, reachesCustomer: false, reversible: true, chatId: null, askedBy, askedAt: AT,
  serverNow: AT, result: 'Shopify said the store was busy. Nothing was tagged.', nudgeAlways: false, approverKind: 'person',
  can: { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false },
})

/** `turns` questions and answers, then the `EXTRA` turns, newest first, as route 24 sends them. */
function messages(turns: number) {
  const out: unknown[] = []
  const run = id22('r', 0)
  for (let n = 0; n < turns + EXTRA; n++) {
    const turn = id22('t', n)
    const extra = n - turns
    const agent = { trace: turn, model: 'sonnet', turnId: turn, runId: run, pos: 2 * n + 1, at: AT }
    out.push({ id: `${turn}.u`, role: 'user', text: `Question ${n + 1}: what changed in refunds this week?`, turnId: turn, runId: run, pos: 2 * n, at: AT })
    if (extra === 0) {
      out.push({ ...agent, id: `${turn}.0`, role: 'agent', part: { type: 'text', text: 'I asked before tagging them.' } })
      out.push({ ...agent, id: `${turn}.1`, role: 'agent', part: { type: 'ask', actionId: ACTION }, steps: stepsSummaryOf(trace(turn)) })
    } else {
      const text = extra === 1 ? DIAGRAM : ANSWERS[n % ANSWERS.length]
      out.push({ ...agent, id: `${turn}.0`, role: 'agent', part: { type: 'text', text }, ...(extra === 2 ? {} : { steps: stepsSummaryOf(trace(turn)) }) })
    }
  }
  return out.reverse()
}

export interface HeldChat {
  id: string
  title: string
  /** Lets every held read through, and any later one at once until `hold`. */
  release(): void
  /** Holds every read from now on, until `release`. A chat starts held. */
  hold(): void
  /** How many reads of the chat the page asked for. */
  reads(): number
  /** How many reads of its turns' steps (route 33) the page asked for. */
  traceReads(): number
  /** Lets the turns' steps reads through (they start held, and stay through once released). */
  releaseSteps(): void
}

/** Makes the chat, and answers every read of it in `page` with `turns` turns and the `EXTRA` ones once released. */
export async function heldChat(page: Page, request: APIRequestContext, turns: number): Promise<HeldChat> {
  const title = `Motion ${Date.now().toString(36)}`
  const id = await createChat(request, dana, undefined, title)
  const real = await call(request, dana, 'GET', `/api/chats/${id}`)
  expect(real.status, real.text).toBe(200)
  const body = { ...real.json, messages: messages(turns), cards: { actions: [card((await me(request, dana)).memberId)], settledQuestions: [] } }
  let reads = 0
  let release!: () => void
  let held!: Promise<void>
  const hold = () => { held = new Promise<void>(r => { release = r }) }
  hold()
  await page.route(`**/api/chats/${id}`, async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    reads++
    await held
    return route.fulfill({ json: body })
  })
  let traceReads = 0
  let releaseSteps!: () => void
  const stepsHeld = new Promise<void>(r => { releaseSteps = r })
  for (let n = 0; n < turns + EXTRA; n++) {
    const turn = id22('t', n)
    await page.route(`**/api/traces/${turn}`, async route => { traceReads++; await stepsHeld; return route.fulfill({ json: trace(turn) }) })
  }
  return { id, title, release: () => release(), hold, reads: () => reads, traceReads: () => traceReads, releaseSteps }
}
