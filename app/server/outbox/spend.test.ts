// A connected tool's call that spends, at the real outbox on D1. Ways it can go wrong, written first:
//  1. a call that carries only a quote's ref shows the ref and no price, or a price that isn't that quote's;
//  2. a stale, used or unmatched quote, or one with a key beside its ref, shows a price;
//  3. "Always allow" is offered, or a level set earlier (or a routine, or a quote on a tool no review names) lets it run;
//  4. what goes out differs from what the agent sent, or the price reaches the words the agent reads back;
//  5. a waiting card keeps its price past its time, or an approved or ended one changes what it said;
//  6. an emoji in the prompt makes a card its own schema refuses, so no card of the task reads.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { ActionCardSchema } from '../../shared/contract/actions.ts'
import { QUOTE_FRESH_MS } from '../../shared/spend.ts'
import { cardOf } from './card.ts'
import { outboxFacts } from './facts.ts'
import type { KeptQuote, TakeQuote } from './spend.ts'
import { openOutbox } from './store.ts'
import { ADMIN, HUB_FACTS, fresh, requestCtx, rowOf, tagArgs, world } from './test-support.ts'
import type { OutboxRequestCtx } from './types.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const REF = 'quote:sampleQuoteRef00000001'
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const QUOTE: KeptQuote = { accountId: 'mcp:higgsfield', tool: 'higgsfield_estimate_image_cost', ref: REF, credits: 0.15, balance: 1.73, what: 'A plain red ceramic mug on a white table', model: 'Z Image, 1:1', count: 1, atMs: T0 - 60_000 }

const connection = (o: Partial<ConnectionWriteTools['writeTools'][number]> = {}): ConnectionWriteTools => ({
  accountId: 'mcp:higgsfield', label: 'Higgsfield', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'generate_image', mode: 'ask', hubName: 'higgsfield_generate_image', defHash: 'b'.repeat(64), description: 'Generate.', inputSchema: { type: 'object' }, spends: { makes: 'image', quotedBy: QUOTE.tool }, ...o }],
})
let tools: ConnectionWriteTools[]
const take = vi.fn<TakeQuote>()
const port = (now: number) => openOutbox({ db, requestId: fresh('sp'), now: () => now, turnLive: async () => true, schedule: async () => {}, facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => tools, takeQuote: take }) })
const request = (args: Record<string, unknown>, ctx: Partial<OutboxRequestCtx> = {}) => port(T0).request(
  requestCtx({ nowMs: T0, asker: AN_ADMIN, origin: 'chat', invocation: { runId: 'r_sp', turnId: 't_sp', toolUseId: fresh('tu') }, ...ctx }),
  { operation: 'mcp.tool.call', args: { connection: 'mcp:higgsfield', tool: 'generate_image', arguments: args } }, { mode: 'tool' },
)
async function waiting(args: Record<string, unknown>, ctx: Partial<OutboxRequestCtx> = {}) {
  const r = await request(args, ctx)
  if (r.outcome !== 'waiting') throw new Error(`not waiting: ${JSON.stringify(r)}`)
  return r.action
}
const card = async (args: Record<string, unknown>, atMs = T0) => cardOf(await waiting(args), AN_ADMIN, atMs)

beforeEach(async () => {
  await world(db)
  tools = [connection()]
  take.mockReset().mockResolvedValue(QUOTE)
})

describe('a call that carries only a quote\'s ref', () => {
  it.each([['an object', { ref: REF }], ['JSON text', JSON.stringify({ ref: REF })]])('says what, how many and the price from the tool\'s own quote (`params` as %s)', async (_, params) => {
    const c = await card({ params })
    expect(take.mock.calls).toEqual([['t_sp', { accountId: 'mcp:higgsfield', tool: QUOTE.tool, ref: REF }]])
    const until = T0 - 60_000 + QUOTE_FRESH_MS
    expect(c.spend).toEqual({ makes: 'image', what: QUOTE.what, model: 'Z Image, 1:1', count: 1, price: { credits: 0.15, balance: 1.73, after: expect.closeTo(1.58, 6), until: { iso: new Date(until).toISOString(), ms: until } } })
    expect(c).toMatchObject({ title: 'Generate 1 image in Higgsfield', can: { approve: true, deny: true, alwaysAllow: false } })
    expect(c).not.toHaveProperty('levelTool')
    expect(c).not.toHaveProperty('says')
  })

  it('what goes out is what the agent sent, and the words it reads back hold no price and nothing of the quote', async () => {
    const row = await waiting({ params: { ref: REF } })
    expect(JSON.parse(row.args_json)).toMatchObject({ arguments: { params: { ref: REF } } })
    const { title, lines } = JSON.parse(row.card_json) as { title: string; lines: string[] }
    expect(lines.join('\n')).toContain(REF)
    expect([title, ...lines].join('\n')).not.toMatch(/0\.15|mug/)
  })

  it('no quote of this person\'s task holds the ref: the card says it isn\'t known, with no price', async () => {
    take.mockResolvedValue(null)
    expect((await card({ params: { ref: REF } })).spend).toEqual({ makes: 'image', quote: 'lost' })
  })

  it.each([['out of date', { atMs: T0 - QUOTE_FRESH_MS }], ['already used', { used: true as const }]])('a quote %s shows what it was for, and no price', async (_, o) => {
    take.mockResolvedValue({ ...QUOTE, ...o })
    expect((await card({ params: { ref: REF } })).spend).toEqual({ makes: 'image', what: QUOTE.what, model: QUOTE.model, count: 1, quote: 'old' })
  })

  it('a key beside the ref changes the call, so the quote isn\'t used for it', async () => {
    expect((await card({ params: { ref: REF, count: 4 } })).spend).toEqual({ makes: 'image', count: 4, quote: 'lost' })
    expect((await card({ params: { ref: REF, prompt: 'Something else' } })).spend).toEqual({ makes: 'image', what: 'Something else' })
    expect(take).not.toHaveBeenCalled()
  })

  it('the whole request in the call: what it asks for, and no price', async () => {
    const c = await card({ params: { prompt: 'A blue bowl', model: 'z_image', count: 2 } })
    expect(c.spend).toEqual({ makes: 'image', what: 'A blue bowl', model: 'Z Image', count: 2 })
    expect(c.title).toBe('Generate 2 images in Higgsfield')
  })

  it('a prompt of emoji past the cap still reads as a card, cut between characters', async () => {
    for (const [prompt, kept] of [['🧵' + 'a'.repeat(299), 300], ['🧵'.repeat(400), 300], ['a'.repeat(298) + '🇬🇧🇬🇧', 299], ['a'.repeat(298) + '👍🏽👍🏽', 299]] as const) {
      const { what } = (await card({ params: { prompt } })).spend!
      expect([...what!], prompt.slice(-8)).toHaveLength(kept)
      expect(what!.endsWith('…') ? prompt.startsWith(what!.slice(0, -1)) : what === prompt).toBe(true)
      expect(what).not.toMatch(/[🇬👍]…$/u)
    }
  })

  it('the consent switch our server turns on beside the ref leaves the call that quote', async () => {
    expect((await card({ params: { ref: REF }, confirm: true })).spend?.price?.credits).toBe(0.15)
  })

  it('the same call again is answered from the card that waits, and takes no second quote', async () => {
    const first = await waiting({ params: { ref: REF } })
    expect((await waiting({ params: { ref: REF } })).id).toBe(first.id)
    expect(take).toHaveBeenCalledTimes(1)
  })
})

describe('the price in time', () => {
  it('a waiting card drops it once its time is up; an approved one keeps the price the person saw', async () => {
    const row = await waiting({ params: { ref: REF } })
    const late = T0 + QUOTE_FRESH_MS
    expect(cardOf(row, AN_ADMIN, late).spend).toMatchObject({ quote: 'old' })
    expect(cardOf(row, AN_ADMIN, late).spend).not.toHaveProperty('price')
    expect(await port(T0 + 1_000).answer(AN_ADMIN, row.id, { choice: 'approve', ifRev: row.rev })).toMatchObject({ action: { state: 'approved' } })
    expect(cardOf((await rowOf(db, row.id))!, AN_ADMIN, late).spend?.price?.credits).toBe(0.15)
  })
})

describe('a card that ended with no approval', () => {
  const late = T0 + QUOTE_FRESH_MS
  it.each(['denied', 'withdrawn', 'expired'] as const)('%s: says what it said then, however late it is read', async state => {
    const row = await waiting({ params: { ref: REF } })
    const ended = (atMs: number) => ({ ...row, state, final_at_ms: atMs })
    expect(cardOf(ended(T0 + 1_000), AN_ADMIN, late).spend?.price?.credits).toBe(0.15)
    expect(cardOf(ended(late), AN_ADMIN, late + 1_000).spend).toMatchObject({ quote: 'old' })
  })
  it('a No, as the store writes it', async () => {
    const row = await waiting({ params: { ref: REF } })
    await port(T0 + 1_000).answer(AN_ADMIN, row.id, { choice: 'deny', ifRev: row.rev })
    const after = (await rowOf(db, row.id))!
    expect(after.state).toBe('denied')
    expect(cardOf(after, AN_ADMIN, late).spend?.price?.credits).toBe(0.15)
  })
  it('one that failed keeps the price that was approved; one whose approval lapsed waits again, so its price can run out', async () => {
    const row = await waiting({ params: { ref: REF } })
    expect(cardOf({ ...row, state: 'failed', approved_at_ms: T0 + 1_000, final_at_ms: late }, AN_ADMIN, late).spend?.price?.credits).toBe(0.15)
    expect(cardOf({ ...row, lapsed_reason: 'paused' }, AN_ADMIN, late).spend).toMatchObject({ quote: 'old' })
  })
})

describe('it asks every time', () => {
  it('on a tool the hub still lists as Always allow, in a chat and in a person\'s routine', async () => {
    tools = [connection({ mode: 'write' })]
    expect(await waiting({ params: { ref: REF } })).toMatchObject({ verdict: 'exact', guardrail: 'unreviewed', approved_by: null })
    expect(await request({ params: { prompt: 'A bowl' } }, { origin: 'routine', chatId: 'c_sp_routine' })).toMatchObject({ outcome: 'waiting', action: { approved_by: null } })
  })

  it('a call that carries a quote asks on a tool no review names; the same tool without one still runs', async () => {
    tools = [connection({ mode: 'write', spends: undefined })]
    const row = await waiting({ params: { ref: REF } })
    expect(cardOf(row, AN_ADMIN, T0)).toMatchObject({ spend: { makes: 'other', quote: 'lost', maybe: true } })
    expect(cardOf(row, AN_ADMIN, T0)).not.toHaveProperty('levelTool')
    expect(await request({ text: 'hello' })).toMatchObject({ outcome: 'approved', action: { approved_by: 'switch' } })
  })

  it('on a tool that changes many records at once, even one listed as Always allow: the card says how many and never offers the level', async () => {
    tools = [connection({ name: 'generate_image', mode: 'write', spends: undefined, bulk: true })]
    const row = await waiting({ items: [{ sku: 'A' }, { sku: 'B' }] })
    expect(row).toMatchObject({ verdict: 'exact', approved_by: null })
    const c = cardOf(row, AN_ADMIN, T0)
    expect(c.title).toBe('Generate image in Higgsfield (2 records)')
    expect(c).not.toHaveProperty('levelTool')
  })

  it('on a bulk tool whose list can\'t be counted: the card says no number and never offers the level', async () => {
    tools = [connection({ name: 'generate_image', mode: 'ask', spends: undefined, bulk: true, uncounted: true })]
    const c = await card({ items: [{ id: 'folder' }, { id: 'link' }] })
    expect(c.title).toBe('Generate image in Higgsfield')
    expect(c).not.toHaveProperty('levelTool')
  })

  it('on a tool the service bills for running: the card says that beside the money mark', async () => {
    tools = [connection({ mode: 'write', spends: { makes: 'other', money: true, billed: true } })]
    const c = await card({ query: 'SELECT 1' })
    expect(c).toMatchObject({ state: 'waiting', movesMoney: true, billedToRun: true })
    expect(ActionCardSchema.parse(c)).toMatchObject({ billedToRun: true })
  })

  it('on a tool that moves real money, even one listed as Always allow: the card says so, with no credits, price or quote', async () => {
    tools = [connection({ mode: 'write', spends: { makes: 'other', money: true } })]
    for (const args of [{ amount: 5000, currency: 'usd' }, { params: { ref: REF } }]) {
      const c = await card(args)
      expect(c).toMatchObject({ state: 'waiting', movesMoney: true })
      expect(c).not.toHaveProperty('spend')
      expect(c).not.toHaveProperty('levelTool')
      // A tab on the build before this field reads the same card without it, never refusing it.
      const { movesMoney: _, ...before } = c
      expect(ActionCardSchema.omit({ movesMoney: true }).parse(c)).toEqual(before)
    }
    expect(take).not.toHaveBeenCalled()
  })

  it('on a tool whose review says it only may spend: the card says may, not that it spends', async () => {
    tools = [connection({ spends: { makes: 'other', maybe: true } })]
    const c = await card({ name: 'Weekly triage' })
    expect(ActionCardSchema.parse(c).spend).toEqual({ makes: 'other', maybe: true })
  })

  it('a tool that doesn\'t spend keeps "Always allow this tool" on its card', async () => {
    tools = [connection({ spends: undefined })]
    const c = await card({ text: 'hello' })
    expect(c.levelTool).toEqual({ name: 'generate_image', defHash: 'b'.repeat(64) })
    expect(c).not.toHaveProperty('spend')
  })
})

it('a step of a whole fix never spends: refused by its number, with nothing written and the quote left for its own card', async () => {
  await db.batch([
    db.prepare('DELETE FROM today_fixes'),
    db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_sp', 'late-orders', 'p_1', 'c_sp_fix', ?, 1)").bind(ADMIN),
  ])
  const steps = [{ operation: 'shopify.order.tag_add' as const, args: tagArgs(1) }, { operation: 'mcp.tool.call' as const, args: { connection: 'mcp:higgsfield', tool: 'generate_image', arguments: { params: { ref: REF } } } }]
  const r = await port(T0).requestSteps(requestCtx({ nowMs: T0, asker: AN_ADMIN, chatId: 'c_sp_fix' }), steps)
  expect(r).toMatchObject({ outcome: 'refused', reason: 'step_spends', step: 2 })
  expect((await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first<{ n: number }>())!.n).toBe(0)
  expect(take).not.toHaveBeenCalled()
  expect(await request({ params: { ref: REF } }, { chatId: 'c_sp_fix' })).toMatchObject({ outcome: 'waiting' })
  await db.prepare('DELETE FROM today_fixes').run()
})
