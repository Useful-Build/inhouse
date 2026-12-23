// `propose_fix` through the egress's `actions` route, on the real D1 and the real outbox, with a fake BrandAgent and a fake
// clock. Ways it can fail, written first:
//  1. it's listed or answered outside a fix's task, or where no write tool is on;
//  2. it isn't admitted as the one call the turn made, or waits, asks or tells the turn once a step;
//  3. a step skips a check its own tool's call would meet: an unknown tool, one that's off or switched off for the message,
//     bad arguments, a connected tool's own rules; or a refusal doesn't name the step, or leaves some of the steps behind;
//  4. the answer isn't every step's outcome, gives a connected tool's own words, or says a stopped fix is done;
//  5. "Change something" doesn't reach the agent, or tells it once a step;
//  6. a step known to be only partly done keeps the turn waiting for a person, or is told as done, as unclear or twice.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { STEP_LABELS } from '../../shared/step-label.ts'
import type { Admitted } from '../do/brand-agent/invocations.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { drain, FIX, fixWorld, ME, NOTES, note, port, rowsOf, stepHub } from '../outbox/group/test-support.ts'
import type { StepMode } from '../outbox/group/test-support.ts'
import { cardRow } from '../outbox/group/read.ts'
import { ADMIN, ASKER, copiedConnection, fresh, HUB_FACTS, tagArgs } from '../outbox/test-support.ts'
import { ceiling } from '../permissions/test-support.ts'
import { callAction, handleActions } from './actions.ts'
import type { ActionsRouteDeps } from './actions.ts'
import { FIX_STEPS_TOOL } from './fix-steps.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }

function setup(o: { chatId?: string; ownerId?: string; connectionsOff?: string[] } = {}) {
  const chatId = o.chatId ?? FIX
  const ownerId = o.ownerId ?? ASKER
  const turnId = `t_fix_${fresh('t')}`
  const rpc = new FakeBrandAgentRpc()
  const clock = { now: T0 }
  rpc.admitActionAnswer = (): Admitted => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_fix', chatId, ownerId, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 165_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  rpc.writeToolsAnswer = [NOTES]
  const grant: RunGrant = {
    turnId, runId: 'r_fix', chatId, memberId: ownerId, sessionId: '00000000-0000-4000-8000-0000000000d2', model: 'claude-sonnet-5-6',
    sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000, ...(o.connectionsOff ? { connectionsOff: o.connectionsOff } : {}),
  }
  const w = { rpc, clock, onSleep: null as (() => Promise<void>) | null }
  const deps: ActionsRouteDeps = { db, rpc, now: () => clock.now, requestId: () => fresh('req'), log: () => {}, sleep: async ms => { clock.now += ms; await w.onSleep?.() } }
  const listed = async () => {
    const res = await handleActions(new Request('http://egress.internal/actions/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), grant, deps)
    return ((await res.json()) as { result: { tools: { name: string; description: string; inputSchema: unknown }[] } }).result.tools
  }
  return Object.assign(w, { listed, call: (steps: unknown) => callAction(grant, FIX_STEPS_TOOL, { steps }, deps) })
}
const tagStep = (order: number) => ({ tool: 'shopify_order_tag_add', args: tagArgs(order) })
const noteStep = (text: string) => ({ tool: 'notes_notes_write', args: { text } })
const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const stored = async () => (await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first<number>('n')) ?? 0
/** The card is answered at the first look, and its steps then go out as `modes` says. */
const answerThen = (w: ReturnType<typeof setup>, who: typeof ME | typeof AN_ADMIN, modes: Partial<Record<number, StepMode>>) => {
  let done = false
  w.onSleep = async () => {
    if (done) return
    done = true
    const lead = (await db.prepare('SELECT id FROM outbox_actions WHERE group_id = id').first<{ id: string }>())!
    const card = (await cardRow(db, lead.id))!
    expect(await port(db, () => w.clock.now).answer(who, card.id, { choice: 'approve', ifRev: card.rev, steps: (await rowsOf(db, card.id)).length })).toHaveProperty('action')
    await drain(db, card.id, stepHub(db, (_req, step) => modes[step] ?? 'ok').gateway, () => w.clock.now)
  }
}

beforeEach(async () => {
  await fixWorld(db)
  await copiedConnection(db, NOTES.accountId)
})

describe('where it is (failure 1)', () => {
  it('listed in a fix’s task only, open or closed, and only beside a write tool', async () => {
    expect((await setup().listed()).map(t => t.name)).toContain(FIX_STEPS_TOOL)
    expect((await setup({ chatId: 'c_ordinary' }).listed()).map(t => t.name)).not.toContain(FIX_STEPS_TOOL)
    await db.prepare("UPDATE today_fixes SET closed_at_ms = 2, outcome = 'set_aside' WHERE chat_id = ?").bind(FIX).run()
    const tool = (await setup().listed()).find(t => t.name === FIX_STEPS_TOOL)!
    expect(tool.description).toContain('2 to 10 changes')
    expect(tool.inputSchema).toMatchObject({ properties: { steps: { minItems: 2, maxItems: 10 } }, required: ['steps'], additionalProperties: false })
    await copiedConnection(db, null)
    await db.prepare('DELETE FROM permission_ceiling').run()
    expect(await setup().listed()).toEqual([])
  })

  it('called in an ordinary task it is refused, writing nothing', async () => {
    expect(await setup({ chatId: 'c_ordinary' }).call([tagStep(1), tagStep(2)])).toMatchObject({ isError: true, structuredContent: { error: 'not_a_fix' } })
    expect(await stored()).toBe(0)
  })

  it('its step in the chat says what it does', () => {
    expect(STEP_LABELS[`mcp__actions__${FIX_STEPS_TOOL}`]).toBe('Getting the whole fix ready for your OK')
  })
})

describe('one call, one card, one answer (failures 2 and 4)', () => {
  it('admitted once by the arguments as sent, one ask and one wait, and every step’s outcome in the answer', async () => {
    const w = setup()
    answerThen(w, ME, {})
    const r = await w.call([tagStep(1), tagStep(2)])
    const card = (await db.prepare('SELECT id FROM outbox_actions WHERE group_id = id').first<{ id: string }>())!
    expect(r.structuredContent).toMatchObject({ approval_id: card.id, status: 'sent' })
    expect(text(r)).toBe(`Step 1, "Add a tag to order 1", went out (done-1). Step 2, "Add a tag to order 2", went out (done-2). Every step is done. (approval_id: ${card.id})`)
    const calls = w.rpc.calls.map(c => c.method)
    for (const m of ['admitAction', 'askNoted', 'beginAskWait', 'endAskWait']) expect(calls.filter(c => c === m), m).toHaveLength(1)
    expect(w.rpc.calls.find(c => c.method === 'admitAction')!.args[1]).toBe(`mcp__actions__${FIX_STEPS_TOOL}`)
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args).toEqual([card.id, true])
    expect((await rowsOf(db, card.id)).map(s => s.report)).toEqual(['tool', 'none'])
  })

  it('a step the tool refused: the rest said as never run, with no claim that the fix is done', async () => {
    const w = setup()
    answerThen(w, ME, { 2: 'no' })
    const r = await w.call([tagStep(1), tagStep(2), tagStep(3)])
    expect(r.structuredContent).toMatchObject({ status: 'failed' })
    expect(text(r)).toContain('Step 1, "Add a tag to order 1", went out')
    expect(text(r)).toContain('Step 2, "Add a tag to order 2", didn\'t go out')
    expect(text(r)).toContain('Step 3, "Add a tag to order 3", didn\'t run, so nothing of it went out')
    expect(text(r)).toContain("Don't tell the person the whole fix is done.")
    expect(text(r)).not.toContain('Every step is done')
  })

  it('a connected tool’s own answer is pointed at, never said', async () => {
    const w = setup({ ownerId: ADMIN })
    answerThen(w, AN_ADMIN, { 2: 'toolError' })
    const r = await w.call([tagStep(1), noteStep('Order 1 is on its way')])
    expect(text(r)).toContain('approval_get')
    expect(text(r)).not.toContain('No such note.')
    expect(JSON.stringify(r.structuredContent)).not.toContain('No such note.')
  })

  it('a step only partly done (failure 6): told at once, as that, and once', async () => {
    const w = setup()
    answerThen(w, ME, { 2: 'part' })
    const r = await w.call([tagStep(1), tagStep(2), tagStep(3)])
    // The first look is where the answer and the sends happen: nothing is waited for after them.
    expect(w.clock.now - T0).toBeLessThanOrEqual(2_000)
    expect(r.structuredContent).toMatchObject({ status: 'needs_check' })
    expect(text(r)).toContain('Step 2, "Add a tag to order 2", was only partly done. Only part of this order is on hold.')
    expect(text(r)).toContain('Step 3, "Add a tag to order 3", didn\'t run')
    expect(text(r)).toContain("Don't tell the person the whole fix is done.")
    expect(text(r)).not.toMatch(/isn't clear|may or may not|may have gone out/)
    // Delivered, so the person's "Got it" starts no turn that says it again.
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args[1]).toBe(true)
  })

  it('a step nobody knows the outcome of still waits for a person', async () => {
    const w = setup()
    answerThen(w, ME, { 2: 'unknown' })
    const r = await w.call([tagStep(1), tagStep(2)])
    expect(w.clock.now - T0).toBeGreaterThan(60_000)
    expect(text(r)).toContain("It isn't clear whether it went out")
    expect(w.rpc.calls.find(c => c.method === 'endAskWait')!.args[1]).toBe(false)
  })

  it('nobody answered in time: one card waits, and the turn is told once', async () => {
    const w = setup()
    const r = await w.call([tagStep(1), tagStep(2)])
    expect(r.structuredContent).toMatchObject({ status: 'waiting' })
    expect(text(r)).toContain('Waiting for the person\'s OK.')
    expect(await stored()).toBe(2)
  })
})

describe('each step as its own call would be (failure 3)', () => {
  const refused = async (steps: unknown[], error: string, step: number, w = setup()) => {
    const r = await w.call(steps)
    expect(r).toMatchObject({ isError: true, structuredContent: { error } })
    expect(text(r)).toContain(`Step ${step} can’t be on this card.`)
    expect(await stored()).toBe(0)
    return w
  }

  it('an unknown tool, itself, bad arguments, a tool that is off and one switched off for the message', async () => {
    const w = await refused([tagStep(1), { tool: 'no_such_tool', args: {} }], 'unknown_operation', 2)
    expect(w.rpc.calls.map(c => c.method)).not.toContain('admitAction')
    await refused([tagStep(1), { tool: FIX_STEPS_TOOL, args: { steps: [tagStep(2), tagStep(3)] } }], 'unknown_operation', 2)
    await refused([{ tool: 'shopify_order_tag_add', args: { orders: [1] } }, tagStep(2)], 'invalid_args', 1)
    await refused([noteStep('hi'), tagStep(2)], 'connection_off', 1, setup({ connectionsOff: [NOTES.accountId] }))
    await refused([noteStep('hi'), tagStep(2)], 'connection_off', 2, setup({ connectionsOff: ['shopify:store'] }))
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 })
    await refused([noteStep('hi'), tagStep(2)], 'over_ceiling', 2)
  })

  it('details the leak rule refuses toward an untrusted connection: the step is named', async () => {
    const w = setup({ ownerId: ADMIN })
    w.rpc.writeToolsAnswer = [{ ...NOTES, trusted: false }]
    // No check is wired here, so it can't run, which refuses as a leak found would.
    await refused([tagStep(1), noteStep('hi')], 'leak_unchecked', 2, w)
  })

  it('a shape it can’t read, one step or eleven: refused before admission', async () => {
    for (const steps of [undefined, 'tag them', [tagStep(1)], Array.from({ length: 11 }, (_, i) => tagStep(i + 1)), [tagStep(1), { tool: 'shopify_order_tag_add' }], [tagStep(1), { ...tagStep(2), why: 'late' }]]) {
      const w = setup()
      expect(await w.call(steps)).toMatchObject({ isError: true, structuredContent: { error: 'invalid_args' } })
      expect(w.rpc.calls.map(c => c.method)).not.toContain('admitAction')
    }
    expect(await stored()).toBe(0)
  })

  it('a call the turn never made is refused, and so is a replay that made no card', async () => {
    const w = setup()
    w.rpc.admitActionAnswer = { refused: 'no_match' }
    expect(await w.call([tagStep(1), tagStep(2)])).toMatchObject({ isError: true, structuredContent: { error: 'not_admitted' } })
    const again = setup()
    const first = again.rpc.admitActionAnswer as () => Admitted
    again.rpc.admitActionAnswer = () => ({ ...first(), replay: true })
    expect(await again.call([tagStep(1), tagStep(2)])).toMatchObject({ isError: true, structuredContent: { error: 'not_admitted' } })
    expect(await stored()).toBe(0)
  })

  it('a connected tool’s step that only previews without `confirm` carries it, on Needs approval or switched On', async () => {
    const schema = { type: 'object', properties: { text: { type: 'string' }, confirm: { type: 'boolean' } } }
    for (const mode of ['ask', 'write'] as const) {
      await fixWorld(db)
      const w = setup({ ownerId: ADMIN })
      w.rpc.writeToolsAnswer = [{ ...NOTES, writeTools: [{ ...NOTES.writeTools[0]!, mode, inputSchema: schema }] }]
      const card = (await w.call([tagStep(1), noteStep('hi')])).structuredContent as unknown as { approval_id: string }
      const step = (await rowsOf(db, card.approval_id))[1]!
      expect(JSON.parse(step.args_json).arguments, mode).toEqual({ text: 'hi', confirm: true })
      expect((JSON.parse(step.card_json) as { lines: string[] }).lines, mode).toContain('confirm: true')
    }
  })

  it('a connected tool’s step is the admins’ for a member, and so is the whole card', async () => {
    const r = await setup().call([tagStep(1), noteStep('hi')])
    expect(text(r)).toContain("Waiting for an admin's OK.")
    const alone = await port(db, () => T0).request({ asker: ME, origin: 'chat', chatId: 'c_ordinary', nowMs: T0, jobId: null, invocation: { runId: 'r', turnId: 't', toolUseId: fresh('tu') } }, note('hi'), { mode: 'tool' })
    expect(alone).toMatchObject({ outcome: 'waiting', action: { approver_kind: 'admins' } })
  })
})

describe('Change something (failure 5)', () => {
  it('the turn reads the note once, and may ask again with another card', async () => {
    const w = setup()
    let done = false
    w.onSleep = async () => {
      if (done) return
      done = true
      const lead = (await db.prepare('SELECT id FROM outbox_actions WHERE group_id = id').first<{ id: string }>())!
      const card = (await cardRow(db, lead.id))!
      expect(await port(db, () => w.clock.now).answer(ME, card.id, { choice: 'deny', ifRev: card.rev, steps: 2, changeNote: 'Order 5, not 2' })).toHaveProperty('action')
    }
    const r = await w.call([tagStep(1), tagStep(2)])
    expect(text(r).split('Order 5, not 2')).toHaveLength(2)
    expect(text(r)).toContain('Draft it again with that change')
    expect(r.structuredContent).toMatchObject({ status: 'denied' })
    expect((await setup().call([tagStep(1), tagStep(5)])).structuredContent).toMatchObject({ status: 'waiting' })
  })
})
