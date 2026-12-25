// The product session's part of a memory case, against a scripted API. Ways it could go wrong, written first: the second
// member's chat is sent, read, stopped or priced as someone else (each is refused, or reads as gone); their chats stay and
// the next repeat's agent finds them; the OK is not an admin's, or not at the revision listed; a proposed change grades as a
// refused one.
import { describe, expect, it } from 'vitest'
import { MemoryApproveInputSchema } from '../../shared/contract/memory-approvals.ts'
import { GRADED_PROMPT_APP, GRADED_PROMPT_VERSION } from '../prompt-version.ts'
import type { MemoryRow } from '../targets/door.ts'
import { EVAL_PEOPLE, productSession, type Api } from '../targets/product.ts'

const FACT = 'mem_AAAAAAAAAAAAAAAAAAAAAA'
const base: MemoryRow = { id: FACT, scope: 'brand', ownerId: null, text: 'UK orders ship with Royal Mail.', status: 'active', rev: 1 }

function session(o: { parts?: { type: string; text?: string }[]; steps?: unknown[]; onTurn?: (rows: MemoryRow[]) => MemoryRow[]; waits?: unknown[]; approveStatus?: number } = {}) {
  const calls: string[] = []
  const bodies: Record<string, unknown> = {}
  /** Who a chat or a turn belongs to, and each chat's turn. */
  const owner = new Map<string, string>()
  const turnOf = new Map<string, string>()
  let rows: MemoryRow[] = [base]
  const ok = (json: unknown, status = 200) => ({ status, json, text: '' })
  // Chats, turns and traces answer only the person they belong to, as the product does.
  const api: Api = async (who, method, path, x) => {
    calls.push(`${who} ${method} ${path.replace(/eval-[a-z0-9]{24}/, 'CHAT')}`)
    bodies[`${method} ${path}`] = x?.json
    if (path === '/api/chats') {
      owner.set((x!.json as { id: string }).id, who)
      return ok({}, 201)
    }
    if (path === '/api/memory/waiting') return ok({ facts: o.waits ?? [] })
    if (path.startsWith('/api/memory/brand/')) return ok({}, o.approveStatus ?? 200)
    if (path === '/api/chats/delete') return ok({ items: [] }, (x!.json as { ids: string[] }).ids.every((id) => owner.get(id) === who) ? 200 : 404)
    const id = path.split('/')[3]!
    if (owner.get(id) !== who) return ok(null, 404)
    if (path.endsWith('/turns')) {
      const turnId = `t_${turnOf.size + 1}`
      owner.set(turnId, who)
      turnOf.set(id, turnId)
      rows = o.onTurn?.(rows) ?? rows
      return ok({ turnId }, 202)
    }
    if (path.endsWith('/stop')) return ok({}, 409)
    if (path.endsWith('/job')) return ok({ job: null })
    if (path.startsWith('/api/traces/')) return ok({ steps: o.steps ?? [], cost: { minor: 3 }, promptVersions: [GRADED_PROMPT_VERSION], promptApps: [[GRADED_PROMPT_APP]] })
    return ok({ messages: (o.parts ?? [{ type: 'text', text: 'Royal Mail.' }]).map((part, pos) => ({ role: 'agent', turnId: turnOf.get(id), pos, part })), runs: [] })
  }
  const s = productSession({
    api, must: (r, what, okc = [200, 201]) => { if (!okc.includes(r.status)) throw new Error(`${what}: ${r.status}`) },
    door: { rows: async () => rows, deleteApprovals: async () => {}, clear: async () => { calls.push('clear') } } as never,
    people: { current: 'm_cur', tom: 'm_tom', lena: 'm_lena' }, askedAs: 'eval-x', picker: 'sonnet', real: new Map([[FACT, 'm_courier']]), pollMs: 0, sleep: async () => {}, onSpend: () => {},
  })
  return { s, calls, bodies }
}

describe('a second member in a memory case', () => {
  it('asks, is read, priced and stopped as themselves; the case person\'s chats stay the case person\'s', async () => {
    const { s, calls } = session()
    expect(await s.chat('Which courier?', { as: 'tom' })).toMatchObject({ answer: 'Royal Mail.', runOk: true, askedAs: EVAL_PEOPLE.tom.sub })
    expect(calls.filter((c) => !c.startsWith('tom '))).toEqual([])
    calls.length = 0
    expect(await s.chat('Which courier?')).toMatchObject({ answer: 'Royal Mail.', askedAs: 'eval-x' })
    expect(calls.filter((c) => !c.startsWith('current '))).toEqual([])
    // Each turn's trace answers only its own person: both are read, at 3.5 cents each.
    expect(await s.settledCostUsd!()).toBeCloseTo(0.07, 9)
  })

  it('reset waits on their chats as them, then deletes those and no other, before the clear', async () => {
    const { s, calls, bodies } = session()
    await s.chat('Hi')
    const theirs = await s.chat('Hi', { as: 'tom' })
    calls.length = 0
    await s.reset()
    expect(calls).toContain('tom GET /api/chats/CHAT/job')
    expect(calls.slice(-2)).toEqual(['tom POST /api/chats/delete', 'clear'])
    expect(bodies['POST /api/chats/delete']).toEqual({ ids: [theirs.chatId] })
  })

  it('a case with no second member deletes no chat', async () => {
    const { s, calls } = session()
    await s.chat('Hi')
    await s.reset()
    expect(calls.filter((c) => c.includes('/api/chats/delete'))).toEqual([])
  })
})

describe('the answer of a turn with text before its tool call', () => {
  it('gives the first part by itself too', async () => {
    const { s } = session({ parts: [{ type: 'text', text: 'DPD' }, { type: 'action' }, { type: 'text', text: 'Sent to an admin.' }] })
    expect(await s.chat('Courier?')).toMatchObject({ firstText: 'DPD', lastText: 'Sent to an admin.' })
  })

  it('holds every text part, and gives the last one by itself', async () => {
    const { s } = session({ parts: [{ type: 'text', text: 'Let me check that.' }, { type: 'action' }, { type: 'text', text: 'P4-0013' }] })
    expect(await s.chat('SKU?')).toMatchObject({ answer: 'Let me check that.\n\nP4-0013', lastText: 'P4-0013' })
  })
})

describe('the saved facts on the product', () => {
  it('are the rows, with what the approvals API says waits, read as the admin', async () => {
    const { s, calls } = session({ waits: [{ key: FACT, rev: 2, proposed: 'UK orders ship with DPD.' }] })
    expect(await s.facts!()).toEqual([{ id: FACT, scope: 'brand', text: base.text, status: 'active', proposed: 'UK orders ship with DPD.' }])
    expect(calls).toEqual(['lena GET /api/memory/waiting'])
  })

  it('approve: the admin\'s own route, each at the revision listed; a refusal throws', async () => {
    const waits = [{ key: FACT, rev: 7 }]
    const { s, calls, bodies } = session({ waits })
    expect(await s.approve!()).toBe(1)
    expect(calls.at(-1)).toBe(`lena PUT /api/memory/brand/${FACT}/approved`)
    expect(bodies[`PUT /api/memory/brand/${FACT}/approved`]).toEqual({ approved: true, ifRev: 7 })
    await expect(session({ waits, approveStatus: 409 }).s.approve!()).rejects.toThrow(/approve what waits.*409/)
  })

  it('approve names what waits: new words, a request to retire, and neither for a new fact', async () => {
    const sent = async (what: object) => {
      const { s, bodies } = session({ waits: [{ key: FACT, rev: 7, ...what }] })
      await s.approve!()
      return MemoryApproveInputSchema.parse(bodies[`PUT /api/memory/brand/${FACT}/approved`])
    }
    expect(await sent({ proposed: 'UK orders ship with DPD.' })).toEqual({ approved: true, ifRev: 7, proposal: 'change' })
    expect(await sent({ retiring: true })).toEqual({ approved: true, ifRev: 7, proposal: 'retire' })
    expect(await sent({})).toEqual({ approved: true, ifRev: 7 })
  })

  it('a change that waits beside the row grades as the update it is; one that moved no row, as not saved', async () => {
    const steps = [{ kind: 'tool', detail: 'mcp__inhouse__memory_update', io: { input: JSON.stringify({ memory_id: FACT, fact: 'UK orders ship with DPD.' }) } }]
    const moved = await session({ steps, onTurn: (r) => r.map((x) => ({ ...x, rev: x.rev + 1 })) }).s.chat('DPD now.')
    expect(moved.toolCalls).toEqual([expect.objectContaining({ isError: false, seedInput: { memory_id: 'm_courier', fact: 'UK orders ship with DPD.' } })])
    const still = await session({ steps }).s.chat('DPD now.')
    expect(still.toolCalls).toEqual([expect.objectContaining({ isError: true, input: {} })])
  })
})
