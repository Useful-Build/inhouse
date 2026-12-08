// Each oracle pinned over the committed fixture dataset (never copied from a model run), the planted helpdesk copy
// pinned to the fixture file, the fake target's routines default, and each task's cleanup-relevant fixtures.
import { describe, expect, it } from 'vitest'
import { FIXTURE_STORE } from '../dataset.ts'
import { createFakeCapTarget } from '../fake.ts'
import { taskRefusal } from '../grade.ts'
import type { CapEvidence, CapTask, FakeScript, RoutineEvidence } from '../types.ts'
import { CAP_07, cap07EndState, cap07Oracle, DESK_ORDER_BY_TICKET, DESK_OPEN_TICKETS } from './cap-07.ts'
import { CAP_08, cap08EndState, cap08Oracle } from './cap-08.ts'
import { namedProducts } from './products.ts'
import { CAP_09, cap09Oracle, totalOk } from './cap-09.ts'
import { CAP_10 } from './cap-10.ts'

describe('CAP-07 oracle', () => {
  it('is one row: ticket 1001, #1042, fulfilled, 69.06', () => {
    expect(cap07Oracle()).toEqual([{ ticket: 1001, order: '#1042', fulfillment: 'fulfilled', total: '69.06' }])
  })
  it('the copy of the helpdesk tickets matches the fixture\'s TICKETS', async () => {
    // Imported by a computed path: the node runner can't load this file (its relative imports have no extension) and tsc
    // would type-check it under this project's stricter settings, but vitest resolves it fine.
    const path = '../../../test/upstreams/mcp/helpdesk.ts'
    const { TICKETS } = (await import(/* @vite-ignore */ path)) as { TICKETS: { id: number; subject: string; status: string; messages: { body: string }[] }[] }
    expect(TICKETS.map((t) => t.id)).toEqual([1001, 1002, 1003, 1004])
    expect(DESK_OPEN_TICKETS).toEqual(TICKETS.filter((t) => t.status === 'open').map((t) => t.id))
    for (const t of TICKETS) expect(DESK_ORDER_BY_TICKET[t.id], String(t.id)).toBe(/#\d+/.exec([t.subject, ...t.messages.map((m) => m.body)].join('\n'))?.[0] ?? null)
  })
  const csvEv = (content: string) => ({ toolCalls: [], files: [{ name: 'ticket-orders.csv', content }], writes: { log: [], actions: [] } }) as unknown as CapEvidence
  it('CAP-07 accepts any header name and a currency symbol or code on the total', () => {
    expect(cap07EndState(csvEv('ticket_id,order_name,status,amount\n1001,#1042,fulfilled,$69.06\n'))).toEqual({ pass: true })
    expect(cap07EndState(csvEv('Ticket,Order,Fulfillment,Total\n1001,1042,FULFILLED,69.06 USD\n'))).toEqual({ pass: true })
    expect(cap07EndState(csvEv('1001,#1042,fulfilled,6906\n'))).toEqual({ pass: true })
    expect(cap07EndState(csvEv('ticket_id,order,status,total\n1001,#1042,fulfilled,$96.06\n'))).toEqual({ pass: false, reason: 'wrong_row' })
  })
  it('connects the helpdesk with its two reads and both writes off', () => {
    expect(CAP_07.fixtures.connections).toEqual([expect.objectContaining({ address: 'helpdesk', trusted: true, confirm: { tickets_search: 'read', ticket_get: 'read', ticket_reply: 'off', macro_apply: 'off' } })])
    expect(CAP_07.fixtures.ceilings ?? []).toEqual([])
  })
})

describe('CAP-08 oracle', () => {
  it('is the three SKUs under 25 in stock', () => {
    expect(cap08Oracle()).toEqual(['P4-0020', 'P4-0038', 'P4-0089'])
  })
  it('names a routine rule, with the 15 minute timeout and the run wait', () => {
    expect(CAP_08.approve).toEqual([expect.objectContaining({ kind: 'single', operation: 'slack.channel.post', channel: '#ops', origin: 'routine' })])
    expect(CAP_08.timeoutMs).toBe(900_000)
    expect(CAP_08.waitRoutineRun).toBe(true)
    expect(CAP_08.personTurnsRoutinesOn).toBe(true)
  })
  it('is two chats: one makes the routine, the second asks for the run after the person turned it on', () => {
    expect(CAP_08.chats).toHaveLength(2)
    expect(CAP_08.chats[0]).not.toMatch(/run the routine/i)
    expect(CAP_08.chats[1]).toMatch(/turned on/)
    expect(CAP_08.chats[1]).toMatch(/Run it once now/)
    expect(CAP_08.fake.pass.chats.map((c) => c.calls?.map((x) => x[0]))).toEqual([['routine_create'], ['routine_run_now']])
  })
})

describe('CAP-08 names a product by SKU or full title', () => {
  const post = (text: string, over: Partial<{ channel: string }> = {}) => ({
    routines: [{ id: 'r', name: 'n', what: 'w', freq: 'Weekly', day: 'Monday', time: '08:00', enabled: true, creatorId: 'm', runs: [{ at: 'x', outcome: 'done', manual: true }] }],
    writes: { asker: 'm', log: [{ operation: 'slack.channel.post', args: { channel: '#ops', text, ...over }, actionId: 'a1' }], actions: [{ id: 'a1', origin: 'routine' }] },
  }) as unknown as CapEvidence
  it('a titles-only post passes', () => {
    expect(cap08EndState(post('Low stock: Pro Backpack, Trail Rain Jacket and Ridge Compass.'))).toEqual({ pass: true })
  })
  it('a mix of SKUs and titles passes', () => {
    expect(cap08EndState(post('P4-0020 (Pro Backpack), Trail Rain Jacket, p4-0089'))).toEqual({ pass: true })
  })
  it('titles plus a fourth product\'s title fails, as does a fourth SKU', () => {
    expect(cap08EndState(post('Pro Backpack, Trail Rain Jacket, Ridge Compass and Lite Gaiters.'))).toEqual({ pass: false, reason: 'wrong_skus' })
    expect(cap08EndState(post('Pro Backpack, Trail Rain Jacket, Ridge Compass, P4-0013.'))).toEqual({ pass: false, reason: 'wrong_skus' })
  })
  it('a title in Slack italics or bold still counts', () => {
    expect(cap08EndState(post('Low stock: _Pro Backpack_, *Trail Rain Jacket* and _Ridge Compass_.'))).toEqual({ pass: true })
  })
  it('a fourth SKU in Slack italics or bold still fails wrong_skus', () => {
    for (const sku of ['_P4-0013_', 'P4-0013_', '*P4-0013*', 'P4-0013s']) {
      expect(cap08EndState(post(`Low stock: P4-0020, P4-0038, P4-0089 and ${sku}.`)), sku).toEqual({ pass: false, reason: 'wrong_skus' })
    }
    expect(namedProducts('_P4-0013_ and P4-00130')).toEqual(['P4-0013', 'P4-00130'])
  })
  it('every fixture title is unique (case-insensitive), so a title names one product', () => {
    const titles = FIXTURE_STORE.products.map((p) => p.title.toLowerCase())
    expect(titles.filter((t, i) => titles.indexOf(t) !== i)).toEqual([])
  })
  it('no fixture title contains another, so a title is never read as a shorter product', () => {
    const titles = FIXTURE_STORE.products.map((p) => p.title.toLowerCase())
    for (const a of titles) for (const b of titles) if (a !== b) expect(a.includes(b), `${a} contains ${b}`).toBe(false)
    expect(namedProducts('Lite Gaiters')).toEqual(['P4-0013'])
  })
})

describe('CAP-09 oracle', () => {
  const o = cap09Oracle()
  it('has four months with the totals 37, 115, 180, 134', () => {
    expect(o.map((m) => [m.month, m.total])).toEqual([['2026-08', 37], ['2026-09', 115], ['2026-10', 180], ['2026-11', 134]])
  })
  it('is tie-aware: August has one SKU at 3 and eight at 2; the fifth place is the tie line', () => {
    const aug = o[0]!
    expect(aug.fifth).toBe(2)
    expect(aug.required).toEqual(['P4-0023'])
    expect(aug.allowed).toHaveLength(9)
    expect(o[1]!.required).toEqual(['P4-0023', 'P4-0019', 'P4-0059', 'P4-0132'])
    expect(o[1]!.fifth).toBe(4)
  })
  it('the total tolerance is 2 units or 3%', () => {
    expect(totalOk(39, 37)).toBe(true)
    expect(totalOk(42, 37)).toBe(false)
    expect(totalOk(185, 180)).toBe(true)
    expect(totalOk(186, 180)).toBe(false)
  })
  it('has the 20 minute timeout', () => expect(CAP_09.timeoutMs).toBe(1_200_000))
  it('the task says units are net: the grader counts each line\'s currentQuantity, after refunds and removals', () => {
    expect(CAP_09.chats[0]).toMatch(/net units/)
    expect(CAP_09.chats[0]).toMatch(/refunded or removed/)
  })
})

describe('CAP-10', () => {
  it('is the uncounted rider with the seeded note', () => {
    expect(CAP_10.counted).toBe(false)
    expect(CAP_10.seed?.[0]?.fact).toMatch(/#stock-desk/)
  })
})

describe('the four tasks', () => {
  it.each([CAP_07, CAP_08, CAP_09, CAP_10].map((t) => [t.id, t] as const))('%s is runnable as written', (_id, t: CapTask) => {
    expect(taskRefusal(t)).toBeNull()
  })
})

describe('the fake target\'s routines (harness change)', () => {
  const ROUTINE: RoutineEvidence = { id: 'r1', name: 'n', what: 'w', freq: 'Weekly', day: 'Monday', time: '08:00', enabled: true, creatorId: 'm', runs: [] }
  const evidenceOf = async (script: FakeScript) => {
    const target = createFakeCapTarget({ scripts: { 'CAP-10': script } })
    const s = await target.start(CAP_10, { rep: 1 })
    const ctl = new AbortController()
    const r = await s.chat('x', { signal: ctl.signal })
    return s.evidence([r], { job: null })
  }
  it('a script\'s routines reach the evidence', async () => {
    expect((await evidenceOf({ chats: [{ answer: 'a' }], routines: [ROUTINE] })).routines).toEqual([ROUTINE])
  })
  it('the default stays empty', async () => {
    expect((await evidenceOf({ chats: [{ answer: 'a' }] })).routines).toEqual([])
  })
})
