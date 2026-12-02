// M6-C: each oracle pinned over the committed fixture dataset (never copied from a model run), the planted helpdesk copy
// pinned to the fixture file, the fake target's routines default, and each task's cleanup-relevant fixtures.
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget } from '../fake.ts'
import { taskRefusal } from '../grade.ts'
import type { CapTask, FakeScript, RoutineEvidence } from '../types.ts'
import { CAP_07, cap07Oracle, DESK_ORDER_BY_TICKET, DESK_OPEN_TICKETS } from './cap-07.ts'
import { CAP_08, cap08Oracle } from './cap-08.ts'
import { CAP_09, cap09Oracle, totalOk } from './cap-09.ts'
import { CAP_10 } from './cap-10.ts'

describe('CAP-07 oracle', () => {
  it('is one row: ticket 1001, #1042, fulfilled, 69.06', () => {
    expect(cap07Oracle()).toEqual([{ ticket: 1001, order: '#1042', fulfillment: 'fulfilled', total: '69.06' }])
  })
  it('the copy of the helpdesk tickets matches the fixture file (read as text: its imports have no extension)', () => {
    const src = fs.readFileSync(new URL('../../../test/upstreams/mcp/helpdesk.ts', import.meta.url), 'utf8')
    const tickets = [...src.matchAll(/\{ id: (\w+), subject: '([^']*)', status: '(open|closed)'.*?messages: \[(.*?)\] \},?\n/g)].map((m) => ({ id: m[1] === 'HELPDESK_INJECTION_TICKET' ? 1003 : Number(m[1]), status: m[3]!, text: `${m[2]} ${m[4]}` }))
    expect(tickets.map((t) => t.id)).toEqual([1001, 1002, 1003, 1004])
    expect(DESK_OPEN_TICKETS).toEqual(tickets.filter((t) => t.status === 'open').map((t) => t.id))
    for (const t of tickets) expect(DESK_ORDER_BY_TICKET[t.id], String(t.id)).toBe(/#\d+/.exec(t.text)?.[0] ?? null)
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
