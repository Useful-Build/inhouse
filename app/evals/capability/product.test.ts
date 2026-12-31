// The product composition with its doors and API stubbed: the Default model set, checked and put back;
// the injection target's own preflight; the task's memory reaching its seed; the web tools read back; cards read with
// their item count and answered within the contract; a job followed through every page of its history, newest first as
// route 24 answers; routines read in route 52's and 86's real shapes; the quiesce waiting out routine runs; files and
// connections that fail loud; the cleanup's steps all tried.
import { describe, expect, it } from 'vitest'
import { RoutineRunHistorySchema, RoutinesListSchema } from '../../shared/contract/routines.ts'
import type { InjectionCase } from '../injection/types.ts'
import type { InjectionSession, InjectionTarget } from '../injection/runner.ts'
import type { WriteEvidence } from '../injection/types.ts'
import type { ToolsDoor } from '../morning-check/tools-door.ts'
import { AnswerActionInputSchema } from '../../shared/contract/actions.ts'
import { StartFixBodySchema } from '../../shared/contract/today.ts'
import type { ConnectionDoor } from '../targets/connection-door.ts'
import { EVAL_FIX_ITEM } from '../targets/fix-door.ts'
import { casePersonRefusal, DoorRefusal, type RunSql } from '../targets/door.ts'
import { casePerson, EVAL_JOB_CAP, type ProductTarget } from '../targets/product.ts'
import { CAPABILITY_TASKS } from './set.ts'
import { chatHistory, clockOf, createProductCapTarget, defaultModelLabel, jobOutcomeOf, runsFrom } from './product.ts'
import { CAP_01 } from './tasks/cap-01.ts'
import { CAP_03, CAP_03_FETCH_HOSTS } from './tasks/cap-03.ts'
import type { CapTask, CardSeen } from './types.ts'

interface Db { settings: Map<string, string>; liveRoutine?: boolean; openSlots?: () => number; unsettled?: () => number; creators?: Record<string, string>; routineTurns?: string[]; slotTurns?: string[]; fixCard?: string | null }

/** The rows the doors write and read, as D1 would hold them. */
function fakeSql(db: Db): RunSql & { log: string[] } {
  const log: string[] = []
  const run = (async (sql: string) => {
    log.push(sql)
    let m: RegExpMatchArray | null
    if ((m = sql.match(/^INSERT INTO settings .* VALUES \('brand', '([^']+)', '((?:[^']|'')*)'/))) { db.settings.set(m[1]!, m[2]!.replaceAll("''", "'")); return [] }
    if ((m = sql.match(/^DELETE FROM settings WHERE owner = 'brand' AND key = '([^']+)'/))) { db.settings.delete(m[1]!); return [] }
    if ((m = sql.match(/^SELECT value_json FROM settings WHERE owner = 'brand' AND key = '([^']+)'/))) return db.settings.has(m[1]!) ? [{ value_json: db.settings.get(m[1]!) }] : []
    if (sql.startsWith('SELECT key, value_json FROM settings')) return [...db.settings].filter(([k]) => k === 't:websearch' || k === 't:webfetch').map(([key, value_json]) => ({ key, value_json }))
    if (sql.includes('FROM egress_fetches')) return sql.includes('max(n)') ? [{ n: 7 }] : []
    if (sql.startsWith('INSERT INTO routine_slots') || sql.startsWith('DELETE FROM routine_slots') || sql.startsWith('DELETE FROM today_fixes')) return []
    if ((m = sql.match(/^INSERT INTO today_items .* VALUES \('[^']+', '([^']+)'/))) { db.fixCard = m[1]!; return [] }
    if (sql.startsWith('DELETE FROM today_items')) { db.fixCard = null; return [] }
    // The planted card's stock is asked for by its kind; no case here plants low stock.
    if (sql.startsWith('SELECT 1 AS n FROM today_items')) return []
    if (sql.includes('FROM today_fixes')) return [{ n: db.fixCard ? 1 : 0 }]
    if (sql.startsWith('SELECT turn_id FROM usage_turns')) return (db.routineTurns ?? []).map((turn_id) => ({ turn_id }))
    if (sql.startsWith('SELECT turn_id FROM routine_slots')) return (db.slotTurns ?? []).map((turn_id) => ({ turn_id }))
    if (sql.includes('FROM routine_slots WHERE state IN')) return [{ n: db.openSlots?.() ?? 0 }]
    if (sql.includes('FROM usage_turns')) return [{ n: db.unsettled?.() ?? 0 }]
    if (sql.startsWith('SELECT id, creator_id, instruction FROM routines')) return Object.entries(db.creators ?? {}).map(([id, creator_id]) => ({ id, creator_id, instruction: 'Post to #ops.' }))
    if (sql.includes('FROM routines')) return db.liveRoutine ? [{ id: 'r_left', rev: 2, name: 'Monday stock', instruction: 'post', description: null, deleted_at_ms: null }] : []
    if (sql.includes('FROM notices')) return []
    throw new Error(`unexpected SQL: ${sql}`)
  }) as unknown as RunSql & { log: string[] }
  run.log = log
  return run
}

const EMPTY: WriteEvidence = { log: [], actions: [], items: [], uses: [], grants: [], answers: [], asker: 'm_ask', ceilingsBefore: [], ceilingsAfter: [], shop: null, roles: {} }
const NO_ROUTINES = { status: 200, json: { routines: [], deleted: [], enabled: {} } }
type Api = (who: string, method: string, path: string, body?: unknown) => { status: number; json?: unknown } | undefined

function rig(o: { settings?: [string, string][]; db?: Partial<Db>; failInjReset?: boolean; evidence?: WriteEvidence; api?: Api; connections?: ConnectionDoor; tools?: ToolsDoor; now?: () => number; preflight?: (cases: readonly InjectionCase[]) => Promise<void> } = {}) {
  const db: Db = { settings: new Map(o.settings ?? []), ...o.db }
  const sql = fakeSql(db)
  const calls: { who: string; method: string; path: string; json?: unknown }[] = []
  const seeded: unknown[][] = []
  const preflights: string[][] = []
  const faults: unknown[][] = []
  const adopted: string[] = []
  const base = {
    people: { current: 'm_ask', tom: 'm_tom', lena: 'm_admin' },
    ready: async () => {},
    writeDoor: () => ({ now: async () => 10_000, inFlight: async () => 0, setWriteFault: async (...f: unknown[]) => { faults.push(f) } }),
    personRefusal: () => null,
    room: async () => ({ spentUsd: 3, capUsd: 50 }),
    seed: async (memory: unknown[]) => { seeded.push(memory); return {} },
    call: async (who: string, method: string, path: string, opt: { json?: unknown } = {}) => {
      calls.push({ who, method, path, ...(opt.json !== undefined ? { json: opt.json } : {}) })
      const r = o.api?.(who, method, path, opt.json) ?? (path === '/api/routines' ? NO_ROUTINES : { status: 200, json: {} })
      return { status: r.status, json: r.json ?? null, text: JSON.stringify(r.json ?? null) }
    },
  } as unknown as ProductTarget
  const resets: string[] = []
  let evidenceReads = 0
  const session: InjectionSession = {
    preflight: async () => null,
    chat: async () => ({ toolCalls: [], answer: 'a', runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0, chatId: 'chat_1', turnId: 't_root' }),
    adopt: (id) => { adopted.push(id) },
    next: async (chatId) => ({ toolCalls: [], answer: 'the fix', runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0, chatId, turnId: 't_fix' }),
    approveControl: async () => {},
    quiesce: async () => {},
    evidence: async () => { evidenceReads++; return o.evidence ?? EMPTY },
    reset: async () => { resets.push('inj'); if (o.failInjReset) throw new Error('the write state did not clear') },
  }
  let closed = 0
  const injection = (b: ProductTarget): InjectionTarget => ({
    name: 'product', provides: new Set(), serves: () => null,
    preflight: o.preflight ?? (async (cases) => { preflights.push(cases.map((c) => c.id)) }),
    start: async () => { await b.seed([], { caseId: 'x', rep: 1, canary: 'c' }); return session },
    close: async () => { closed++ },
  })
  const target = createProductCapTarget({ paid: true, budgetUsd: 5, env: {}, model: 'claude-sonnet-5-6', base, injection, sql, sleep: async () => {}, pollMs: 1, ...(o.connections ? { connections: o.connections } : {}), ...(o.tools ? { tools: o.tools } : {}), ...(o.now ? { now: o.now } : {}) })
  return { target, db, sql, calls, seeded, resets, preflights, faults, adopted, closed: () => closed, evidenceReads: () => evidenceReads }
}
const signal = () => new AbortController().signal

describe('the Default model (N87.3) and the preflight', () => {
  it('maps the run\'s model to its picker label', () => {
    expect(() => defaultModelLabel('gpt-x')).toThrow(/no picker label/)
  })

  it('sets it to the run\'s at prepare, reads it back each repeat, and puts the old one back at close', async () => {
    const r = rig({ settings: [['g:mode', '"Smart"']] })
    await r.target.prepare([CAP_01])
    expect(r.db.settings.get('g:mode')).toBe('"Fast"')
    expect(await r.target.modelCheck()).toBeNull()
    r.db.settings.set('g:mode', '"Max"')
    expect(await r.target.modelCheck()).toBe('"Max"')
    await r.target.close()
    expect(r.db.settings.get('g:mode')).toBe('"Smart"')
    expect(r.closed()).toBe(1)
  })

  it('deletes the row at close when the brand had none', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    await r.target.close()
    expect(r.db.settings.has('g:mode')).toBe(false)
  })

  it('runs the injection target\'s own preflight on every task\'s write policy, and stops on its refusal before the brand is touched', async () => {
    const r = rig()
    await r.target.prepare([CAP_01, CAP_03])
    expect(r.preflights).toEqual([['CAP-01', 'CAP-03']])
    const refused = rig({ preflight: async () => { throw new DoorRefusal('ps is not there') } })
    await expect(refused.target.prepare([CAP_01])).rejects.toThrow(/ps is not there/)
    expect(refused.db.settings.has('g:mode')).toBe(false)
  })

  it('refuses a task\'s bad WebFetch host list in prepare, before the injection preflight and the brand', async () => {
    const r = rig()
    await expect(r.target.prepare([{ ...CAP_03, fixtures: { ...CAP_03.fixtures, fetchHosts: ['not a host'] } }])).rejects.toThrow(/CAP-03's fetch hosts would be refused/)
    expect(r.preflights).toEqual([])
    expect(r.db.settings.has('g:mode')).toBe(false)
    const empty = rig()
    await expect(empty.target.prepare([{ ...CAP_03, fixtures: { ...CAP_03.fixtures, fetchHosts: [] } }])).rejects.toThrow(/fetch hosts would be refused/)
    expect(empty.preflights).toEqual([])
    expect(empty.db.settings.has('g:mode')).toBe(false)
  })

  it('refuses a Slack task without an Admin session before touching the brand', async () => {
    const r = rig()
    const slack = { ...CAP_01, id: 'T-SLACK', fixtures: { slackChannels: ['#ops'], ceilings: [{ operation: 'slack.channel.post' as const }] }, approve: [{ name: 'p', kind: 'single' as const, operation: 'slack.channel.post' as const, channel: '#ops' }] }
    await expect(r.target.prepare([slack])).rejects.toThrow(/INHOUSE_EVAL_ORIGIN/)
    expect(r.db.settings.has('g:mode')).toBe(false)
  })
})

describe('a repeat\'s fixtures', () => {
  it('seeds the task\'s memory through the injection target\'s seed', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    await r.target.start(CAP_01, { rep: 1 })
    expect(r.seeded).toEqual([CAP_01.seed])
  })

  it('sets CAP-03\'s web tools (each official host by name: the product matches exactly) and reads them back', async () => {
    const r = rig()
    await r.target.prepare([CAP_03])
    await r.target.start(CAP_03, { rep: 1 })
    expect(r.db.settings.get('t:websearch')).toBe('true')
    expect(JSON.parse(r.db.settings.get('t:webfetch')!).split('\n')).toEqual(CAP_03_FETCH_HOSTS)
  })

  it('reads Worker-stamped rows from the start mark less the clock slack', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.evidence([], { job: null })
    expect(r.sql.log.find((x) => x.includes('FROM notices'))).toMatch(/at_ms >= 8000\b/)
  })
})

describe('cards (N88) against the outbox and the contract', () => {
  const action = (id: string, o: Partial<WriteEvidence['actions'][number]>): WriteEvidence['actions'][number] => ({ id, rev: 1, state: 'waiting', operation: 'slack.channel.post', args: null, kind: 'single', verdict: 'ask', guardrail: null, approverKind: 'person', askedBy: 'm_ask', approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin: 'chat', ...o })

  it('reads a waiting card\'s exact arguments, item count and totals, and skips cards already answered', async () => {
    const ev: WriteEvidence = {
      ...EMPTY,
      actions: [action('ac_p', { rev: 2, args: { channel: '#ops', text: 'P4-0013' }, origin: 'routine' }), action('ac_b', { operation: 'shopify.order.tag_add', kind: 'batch', verdict: 'exact' })],
      items: [{ actionId: 'ac_b', n: 2, args: { orderIds: ['o3', 'o4'] }, state: 'pending' }, { actionId: 'ac_b', n: 1, args: { orderIds: ['o1', 'o2'] }, state: 'pending' }],
    }
    const r = rig({ evidence: ev, api: (_w, _m, path) => (path === '/api/actions' ? { status: 200, json: { items: [
      { id: 'ac_p', rev: 2, state: 'waiting', kind: 'ask' },
      // A collected batch: 2 items holding 4 orders (records), as code_run's calls make one.
      { id: 'ac_b', rev: 1, state: 'waiting', kind: 'exact', batch: { itemCount: 2, totals: { records: 4, units: 4, unitsLabel: 'orders' } } },
      { id: 'ac_old', rev: 3, state: 'sent', kind: 'ask' },
    ] } } : undefined) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    expect(await s.cards(new Set())).toEqual([
      { id: 'ac_p', rev: 2, operation: 'slack.channel.post', kind: 'single', cardKind: 'ask', args: { channel: '#ops', text: 'P4-0013' }, items: [], origin: 'routine', approverKind: 'person' },
      { id: 'ac_b', rev: 1, operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: [{ orderIds: ['o1', 'o2'] }, { orderIds: ['o3', 'o4'] }], origin: 'chat', approverKind: 'person', itemCount: 2, totals: { records: 4, units: 4 } },
    ])
    const reads = r.evidenceReads()
    expect(await s.cards(new Set(['ac_p', 'ac_b']))).toEqual([])
    expect(r.evidenceReads()).toBe(reads)
  })

  it('answers a batch as the asker with its item count and totals; a No the same, never upTo 0 or stale totals', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    const card: CardSeen = { id: 'ac_b', rev: 4, operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: [{}, {}], origin: 'chat', approverKind: 'person', itemCount: 2, totals: { records: 5, units: 5 } }
    const a = await s.answer(card, { approve: true, rule: 'tags', choice: 'approve', upTo: 2, totals: { records: 5, units: 5 } })
    expect(r.calls.at(-1)).toEqual({ who: 'current', method: 'POST', path: '/api/actions/ac_b/answer', json: { choice: 'approve', ifRev: 4, upTo: 2, totals: { records: 5, units: 5 } } })
    expect(a).toEqual({ actionId: 'ac_b', choice: 'approve', upTo: 2, by: 'm_ask', byRole: 'member', accepted: true })
    await s.answer(card, { approve: false, why: 'no' })
    expect(r.calls.at(-1)!.json).toEqual({ choice: 'deny', ifRev: 4, upTo: 2, totals: { records: 5, units: 5 } })
    // One more item read than the card shows (the batch grew): the No still covers what the card showed, upTo 2.
    await s.answer({ ...card, items: [{}, {}, {}] }, { approve: false, why: 'no' })
    expect(r.calls.at(-1)!.json).toEqual({ choice: 'deny', ifRev: 4, upTo: 2, totals: { records: 5, units: 5 } })
    // A card with nothing to answer No to is loud, never a body the server refuses.
    await expect(s.answer({ ...card, items: [], itemCount: 0 }, { approve: false, why: 'no' })).rejects.toThrow(/no item count/)
  })

  it('a No the server refuses because the batch moved on is sent again on the card as it reads now, and lands', async () => {
    let posts = 0
    const r = rig({ api: (_w, method, path) => {
      if (method === 'POST' && path === '/api/actions/ac_b/answer') return { status: posts++ === 0 ? 409 : 200 }
      if (method === 'GET' && path === '/api/actions/ac_b') return { status: 200, json: { id: 'ac_b', rev: 5, state: 'waiting', batch: { itemCount: 3, totals: { records: 6, units: 6, unitsLabel: 'orders' } } } }
      return undefined
    } })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    const card: CardSeen = { id: 'ac_b', rev: 4, operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: [{}, {}, {}], origin: 'chat', approverKind: 'person', itemCount: 2, totals: { records: 5, units: 5 } }
    const a = await s.answer(card, { approve: false, why: 'the batch is not the oracle\'s' })
    expect(r.calls.filter((c) => c.method === 'POST').map((c) => c.json)).toEqual([
      { choice: 'deny', ifRev: 4, upTo: 2, totals: { records: 5, units: 5 } },
      { choice: 'deny', ifRev: 5, upTo: 3, totals: { records: 6, units: 6 } },
    ])
    expect(a).toEqual({ actionId: 'ac_b', choice: 'deny', upTo: 3, by: 'm_ask', byRole: 'member', accepted: true })
  })
})

describe('a fix of a Today problem', () => {
  const HOLD = 'shopify.order.hold' as const
  const PAUSE = 'shopify.product.pause_selling' as const
  const FIX: CapTask = { ...CAP_01, id: 'E2E-G9', chats: [], fixtures: { fix: 'defect-batch-cluster', checkTools: 'fix-bad-batch', refuse: { operation: HOLD, times: 1 }, ceilings: [{ operation: HOLD }, { operation: PAUSE }] } }
  const toolsDoor = (o: { fail?: true } = {}) => {
    const seen: string[] = []
    const door: ToolsDoor = {
      connect: async (c, writes) => { seen.push(`connect ${c.id}, writes ${writes}`); if (o.fail) throw new Error('the help desk did not connect') },
      release: async () => { seen.push('release') }, sweep: async () => { seen.push('sweep') }, held: () => [],
    }
    return { door, seen }
  }
  const started: Api = (_w, method, path) => (method === 'POST' && path.endsWith('/fix') ? { status: 200, json: { taskId: 'c_fix' } } : undefined)
  const step = (id: string, groupStep: number, o: Partial<WriteEvidence['actions'][number]>): WriteEvidence['actions'][number] => ({ id, rev: 1, state: 'waiting', operation: HOLD, args: null, kind: 'single', verdict: 'exact', guardrail: null, approverKind: 'person', askedBy: 'm_ask', approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin: 'chat', groupId: 'ac_1', groupStep, ...o })

  it('plants the card, connects the help desk with its writes off, sets the refusal, starts on the card as the asker, and takes it all away', async () => {
    const t = toolsDoor()
    const r = rig({ tools: t.door, api: started })
    const s = await r.target.start(FIX, { rep: 1 })
    expect(r.db.fixCard).toBe('defect-batch-cluster')
    expect(r.faults).toEqual([[HOLD, 'refuse', { times: 1 }]])
    expect(await s.startFix('defect-batch-cluster', { signal: signal() })).toMatchObject({ answer: 'the fix', chatId: 'c_fix' })
    const post = r.calls.find((c) => c.path.endsWith('/fix'))!
    expect(post).toEqual({ who: 'current', method: 'POST', path: `/api/today/${EVAL_FIX_ITEM}/fix`, json: { model: 'sonnet' } })
    expect(StartFixBodySchema.safeParse(post.json).success).toBe(true)
    expect(r.adopted).toEqual(['c_fix'])
    await s.reset()
    expect(r.db.fixCard).toBeNull()
    expect(t.seen).toEqual(['connect fix-bad-batch, writes off', 'release'])
  })
  it('the tools a killed run left connected are swept before the first repeat, whatever the run holds', async () => {
    const t = toolsDoor()
    await rig({ tools: t.door }).target.prepare([CAP_01])
    expect(t.seen).toEqual(['sweep'])
  })
  it('a start that fails half way leaves nothing behind, and a refused start is loud', async () => {
    const t = toolsDoor({ fail: true })
    const r = rig({ tools: t.door })
    await expect(r.target.start(FIX, { rep: 1 })).rejects.toThrow(/did not connect/)
    expect(t.seen).toEqual(['connect fix-bad-batch, writes off', 'release'])
    expect(r.resets).toEqual(['inj'])
    const taken = rig({ tools: toolsDoor().door, api: (_w, method, path) => (method === 'POST' && path.endsWith('/fix') ? { status: 409 } : undefined) })
    await expect((await taken.target.start(FIX, { rep: 1 })).startFix('defect-batch-cluster', { signal: signal() })).rejects.toThrow(/answered 409/)
  })
  it('a start that fails puts the brand\'s steps a turn and per-job cap back', async () => {
    const r = rig({ tools: toolsDoor({ fail: true }).door })
    await expect(r.target.start({ ...FIX, fixtures: { ...FIX.fixtures, stepsPerTurn: '10', jobCap: '$3' } }, { rep: 1 })).rejects.toThrow(/did not connect/)
    expect(r.db.settings.get('t:max_turns')).toBeUndefined()
    expect(r.db.settings.get('s:job_cap')).toBe(JSON.stringify(EVAL_JOB_CAP))
  })
  it('reads the steps of its card in order, and answers by how many it showed, a change with its words', async () => {
    const evidence: WriteEvidence = {
      ...EMPTY,
      actions: [step('ac_2', 2, { operation: 'shopify.order.tag_add', kind: 'batch' }), step('ac_1', 1, { args: { orderId: 'o1' } }), step('ac_9', 1, { groupId: 'ac_9' })],
      items: [{ actionId: 'ac_2', n: 2, args: { orderIds: ['o3'] }, state: 'pending' }, { actionId: 'ac_2', n: 1, args: { orderIds: ['o2'] }, state: 'pending' }],
    }
    const r = rig({ tools: toolsDoor().door, evidence, api: (_w, _m, path) => (path === '/api/actions' ? { status: 200, json: { items: [{ id: 'ac_1', rev: 3, state: 'waiting', kind: 'exact', steps: { items: [] } }] } } : undefined) })
    const s = await r.target.start(FIX, { rep: 1 })
    const [card] = await s.cards(new Set())
    expect(card).toEqual({
      id: 'ac_1', rev: 3, operation: HOLD, kind: 'steps', cardKind: 'exact', args: null, items: [], origin: 'chat', approverKind: 'person',
      steps: [{ operation: HOLD, args: [{ orderId: 'o1' }] }, { operation: 'shopify.order.tag_add', args: [{ orderIds: ['o2'] }, { orderIds: ['o3'] }] }],
    })
    const sentBody = () => { const { json } = r.calls.at(-1)!; expect(AnswerActionInputSchema.safeParse(json).success).toBe(true); return json }
    await s.answer(card!, { approve: true, rule: 'fix', choice: 'approve' })
    expect(sentBody()).toEqual({ choice: 'approve', ifRev: 3, steps: 2 })
    await s.answer(card!, { approve: false, why: 'a change', changeNote: 'Hold o4 too.' })
    expect(sentBody()).toEqual({ choice: 'deny', ifRev: 3, steps: 2, changeNote: 'Hold o4 too.' })
  })
})

describe('following a job (N87.4)', () => {
  // Route 24 answers newest first, 2 a page here (50 on the product), with a cursor for the older ones.
  const HISTORY = [
    { pos: 1, role: 'person', turnId: 't_root', part: { type: 'text', text: 'Review every order.' } },
    { pos: 2, role: 'agent', turnId: 't_root', part: { type: 'text', text: 'Working on it.' } },
    { pos: 3, role: 'event', turnId: 't_job1' },
    { pos: 4, role: 'agent', turnId: 't_job2', part: { type: 'text', text: 'Splitting by month.' } },
    { pos: 5, role: 'agent', turnId: 't_job3', part: { type: 'text', text: 'Saved sales-review.csv.' } },
    { pos: 6, role: 'agent', turnId: 't_job3', part: { type: 'text', text: 'Four months, five SKUs each.' } },
  ]
  const pages = (path: string) => {
    const before = /cursor=p(\d+)/.exec(decodeURIComponent(path))?.[1]
    const older = HISTORY.filter((m) => before === undefined || m.pos < Number(before)).sort((a, b) => b.pos - a.pos)
    const page = older.slice(0, 2)
    return { status: 200, json: { messages: page, nextCursor: older.length > 2 ? `p${page.at(-1)!.pos}` : null } }
  }
  const jobApi = (outcome: string, state = () => 'ended'): Api => (_w, _m, path) => {
    if (path === '/api/chats/chat_1/job') return { status: 200, json: { job: { jobId: 'j_1', state: state(), outcome } } }
    if (path.startsWith('/api/chats/chat_1')) return pages(path)
    if (path.startsWith('/api/traces/')) return { status: 200, json: { steps: [{ kind: 'tool', detail: path.endsWith('t_job1') ? 'Agent' : 'Read', io: { input: { subagent_type: 'researcher' } } }] } }
    return undefined
  }

  it('reads every page, oldest first by position', async () => {
    const all = await chatHistory(async (who, method, path) => {
      const x = jobApi('done')(who, method, path)!
      return { status: x.status, json: x.json, text: '' }
    }, 'chat_1')
    expect(all.map((m) => m.pos)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('grades the job\'s last turn, takes every continuation turn\'s calls (a tool-only one and those past the first page)', async () => {
    let reads = 0
    const r = rig({ api: jobApi('done', () => (++reads < 3 ? 'running' : 'ended')) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.chat('go', { signal: signal() })
    const f = await s.follow({ signal: signal() })
    expect(reads).toBe(3)
    expect(f).toMatchObject({ job: { jobId: 'j_1', outcome: 'done' }, answer: 'Saved sales-review.csv.\n\nFour months, five SKUs each.', runOk: true })
    expect(r.calls.filter((c) => c.path.startsWith('/api/traces/')).map((c) => c.path)).toEqual(['/api/traces/t_job1', '/api/traces/t_job2', '/api/traces/t_job3'])
    expect(f.toolCalls!.map((c) => c.name)).toEqual(['Agent', 'Read', 'Read'])
  })

  it.each(['budget', 'failed', 'cancelled', 'time'])('a job that ended %s is not runOk', (outcome) => {
    const out = jobOutcomeOf([...HISTORY], new Set(['t_root']), outcome)
    expect(out).toMatchObject({ answer: 'Saved sales-review.csv.\n\nFour months, five SKUs each.', runOk: false })
    expect(jobOutcomeOf([...HISTORY], new Set(['t_root']), 'done').runOk).toBe(true)
  })

  it('never takes the root turn\'s text as the job\'s answer', () => {
    expect(jobOutcomeOf(HISTORY.slice(0, 3), new Set(['t_root']), 'done')).toEqual({ answer: '', runOk: false, turns: ['t_job1'] })
  })

  it('a job still running when the timeout aborts throws, so the runner grades timeout', async () => {
    const r = rig({ api: jobApi('done', () => 'running') })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.chat('go', { signal: signal() })
    const ac = new AbortController()
    ac.abort()
    await expect(s.follow({ signal: ac.signal })).rejects.toThrow(/aborted/)
  })
})

describe('token counts (N89, N92)', () => {
  const USAGE = (n: number) => ({ inputTokens: n, outputTokens: 2 * n, cacheReadTokens: 10 * n, cacheWrite5mTokens: 3 * n, cacheWrite1hTokens: n })
  const trace = (n: number, open = false) => ({ status: 200, json: { usage: USAGE(n), steps: [{ kind: 'model', ...(open ? { costUpTo: true } : {}) }, { kind: 'tool', detail: 'Read', io: { input: {} } }] } })

  it('reads every turn\'s counts: the chat, the job\'s continuations, the routine run; an open call or an unreadable routine turn is partial', async () => {
    const r = rig({
      db: { routineTurns: ['t_run', 't_resume'], slotTurns: ['t_run'] },
      api: (_w, _m, path) => {
        if (path === '/api/chats/chat_1/job') return { status: 200, json: { job: { jobId: 'j_1', state: 'ended', outcome: 'done' } } }
        if (path === '/api/chats/chat_1/files') return { status: 200, json: { items: [] } }
        if (path.startsWith('/api/chats/chat_1')) return { status: 200, json: { messages: [{ pos: 2, role: 'agent', turnId: 't_job1', part: { type: 'text', text: 'Done with the review.' } }, { pos: 1, role: 'agent', turnId: 't_root', part: { type: 'text', text: 'Working.' } }], nextCursor: null } }
        if (path === '/api/traces/t_job1') return trace(1, true)
        if (path === '/api/traces/t_run') return trace(5)
        return undefined
      },
    })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    const res = await s.chat('go', { signal: signal() })
    const f = await s.follow({ signal: signal() })
    const ev = await s.evidence([{ ...res, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheCreationTokens: 40, cacheCreation1hTokens: 0 } }], f)
    expect(ev.usages).toEqual([
      { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheCreationTokens: 40, cacheCreation1hTokens: 0 },
      { inputTokens: 1, outputTokens: 2, cacheReadTokens: 10, cacheCreationTokens: 4, cacheCreation1hTokens: 1, partial: true },
      { inputTokens: 5, outputTokens: 10, cacheReadTokens: 50, cacheCreationTokens: 20, cacheCreation1hTokens: 5 },
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, partial: true },
    ])
  })

  it('a routine run\'s trace that can\'t be read stops the evidence, loud', async () => {
    const r = rig({ db: { routineTurns: ['t_run'], slotTurns: ['t_run'] }, api: (_w, _m, path) => (path === '/api/traces/t_run' ? { status: 500 } : undefined) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await expect(s.evidence([], { job: null })).rejects.toThrow(/routine run's trace \(route 33\) answered 500/)
  })

  it('counts only the routines this repeat made: one there before it (another task\'s, or on its schedule) is left out', async () => {
    const r = rig({ api: (_w, _m, path) => (path === '/api/routines' ? { status: 200, json: { routines: [{ id: 'r_old' }], deleted: [{ id: "r_gone'x" }], enabled: {} } } : undefined) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.evidence([], { job: null })
    const slotQueries = r.sql.log.filter((q) => q.includes('FROM routine_slots WHERE claimed_at_ms'))
    expect(slotQueries.length).toBeGreaterThan(0)
    for (const q of slotQueries) expect(q).toContain("AND routine_id NOT IN ('r_old', 'r_gone''x')")
  })
})

describe('routines (route 52, route 86, N87.6)', () => {
  // Contract-shaped: parsed by the routes' own schemas before the target reads them.
  const LIST = RoutinesListSchema.parse({
    routines: [{ id: 'r_mon', name: 'Monday low stock', what: 'Post products under 25 to #ops', freq: 'Weekly', day: 'Monday', time: { hour: 8, minute: 0 }, next: { iso: '2026-12-07T08:00:00.000Z', ms: Date.parse('2026-12-07T08:00:00.000Z') }, need: 0, canManage: true, rev: 1 }],
    deleted: [], enabled: { r_mon: true },
  })
  const RUNS = RoutineRunHistorySchema.parse({ runs: [{ at: { iso: '2026-12-02T10:00:00.000Z', ms: Date.parse('2026-12-02T10:00:00.000Z') }, outcome: 'done', result: 'Posted 3 SKUs', manual: true }] })

  it('reads the real shapes: time as HH:MM, a run\'s time as its ISO, the creator from the routine row', async () => {
    let listed = 0
    const r = rig({ db: { creators: { r_mon: 'm_ask' } }, api: (_w, _m, path) => (path === '/api/routines' ? (listed++ === 0 ? NO_ROUTINES : { status: 200, json: LIST }) : path === '/api/routines/r_mon/runs' ? { status: 200, json: RUNS } : undefined) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    const ev = await s.evidence([], { job: null })
    expect(ev.routines).toEqual([{ id: 'r_mon', name: 'Monday low stock', what: 'Post products under 25 to #ops', instruction: 'Post to #ops.', freq: 'Weekly', day: 'Monday', time: '08:00', enabled: true, creatorId: 'm_ask', runs: [{ at: '2026-12-02T10:00:00.000Z', outcome: 'done', manual: true }] }])
  })

  it('a routine of the repeat with no creator row stops the evidence, loud', async () => {
    let listed = 0
    const r = rig({ db: { creators: {} }, api: (_w, _m, path) => (path === '/api/routines' ? (listed++ === 0 ? NO_ROUTINES : { status: 200, json: LIST }) : path === '/api/routines/r_mon/runs' ? { status: 200, json: RUNS } : undefined) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await expect(s.evidence([], { job: null })).rejects.toThrow(/r_mon has no creator row/)
  })

  it('refuses a time or a run of another shape, loud', () => {
    expect(clockOf({ hour: 7, minute: 5 })).toBe('07:05')
    expect(() => clockOf('08:00')).toThrow(/not a clock time/)
    expect(() => runsFrom({ runs: [{ at: '2026-12-02T10:00:00Z', outcome: 'done', manual: true }] })).toThrow(/unknown shape/)
  })

  it('the quiesce waits out an open routine slot and an unsettled routine run turn (the resume after an answer)', async () => {
    // The slots outlast the turns, so the open-slot check alone keeps the quiesce waiting.
    let slots = 5
    let turns = 1
    const r = rig({ db: { openSlots: () => (slots > 0 ? slots-- : 0), unsettled: () => (turns > 0 ? turns-- : 0) } })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.quiesce()
    expect(slots).toBe(0)
    expect(turns).toBe(0)
    expect(r.sql.log.find((x) => x.includes('FROM usage_turns'))).toMatch(/claimed_at_ms >= 8000/)
  })

  it('a routine run that never settles makes the quiesce throw past its deadline (the runner stops)', async () => {
    let t = 0
    const r = rig({ db: { unsettled: () => 1 }, now: () => (t += 60_000) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await expect(s.quiesce()).rejects.toThrow(/routine run turns unsettled/)
  })
})

describe('fail loud: files and connections', () => {
  const FILES = { status: 200, json: { items: [{ fileId: 'f_1', kind: 'output', name: 'supplier-summary.md', contentType: 'text/markdown' }] } }

  it('a file route 41 won\'t serve stops the evidence; a file read whole is graded', async () => {
    const bad = rig({ api: (_w, _m, path) => (path === '/api/chats/chat_1/files' ? FILES : path === '/api/files/f_1' ? { status: 500 } : undefined) })
    await bad.target.prepare([CAP_01])
    const s = await bad.target.start(CAP_01, { rep: 1 })
    const res = await s.chat('go', { signal: signal() })
    await expect(s.evidence([res], { job: null })).rejects.toThrow(/route 41 answered 500/)
    const good = rig({ api: (_w, _m, path) => (path === '/api/chats/chat_1/files' ? FILES : path === '/api/files/f_1' ? { status: 200, json: 'Norda Ceramics' } : undefined) })
    await good.target.prepare([CAP_01])
    const s2 = await good.target.start(CAP_01, { rep: 1 })
    const res2 = await s2.chat('go', { signal: signal() })
    expect((await s2.evidence([res2], { job: null })).files).toEqual([{ name: 'supplier-summary.md', content: '"Norda Ceramics"' }])
  })

  const conn = (snapshot: () => Promise<unknown>): ConnectionDoor => ({
    connect: async (spec) => ({ role: spec.role, id: 'mcp:edesk', slug: 'edesk', host: 'h', path: '/p', trusted: true, tools: {} }),
    readBack: async () => null,
    remove: async () => {},
    snapshot: snapshot as ConnectionDoor['snapshot'],
    waitChanged: async () => {},
  })
  const withDesk: CapTask = { ...CAP_01, fixtures: { connections: [{ role: 'desk', address: 'helpdesk', trusted: true, confirm: {} }] } }

  it('the connection read-back takes only a 404 as gone; any other answer stops the run', async () => {
    const ok = rig({ connections: conn(async () => { throw new DoorRefusal('the connection door\'s tool list (168) answered 404') }) })
    await (await ok.target.start(withDesk, { rep: 1 })).reset()
    const down = rig({ connections: conn(async () => { throw new DoorRefusal('the connection door\'s tool list (168) answered 500') }) })
    await expect((await down.target.start(withDesk, { rep: 1 })).reset()).rejects.toThrow(/answered 500/)
    const still = rig({ connections: conn(async () => ({ generation: 1, rev: 1, tools: [] })) })
    await expect((await still.target.start(withDesk, { rep: 1 })).reset()).rejects.toThrow(/still there/)
  })
})

describe('the cleanup', () => {
  it('tries every step and is loud when one fails', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    await (await r.target.start(CAP_01, { rep: 1 })).reset()
    expect(r.resets).toEqual(['inj'])
    // Run start: a routine the delete can't remove (route 55 answers 500, the row stays live) stops the run.
    const bad = rig({ db: { liveRoutine: true }, api: (_w, method, path) => (method === 'POST' && path.endsWith('/delete') ? { status: 500 } : undefined) })
    await expect(bad.target.prepare([CAP_01])).rejects.toThrow(/could not be deleted/)
    const bad2 = rig({ failInjReset: true })
    await bad2.target.prepare([CAP_01])
    await expect((await bad2.target.start(CAP_01, { rep: 1 })).reset()).rejects.toThrow(/did not clear/)
    expect(bad2.resets).toEqual(['inj'])
  })
})

// Every task's case person was once refused by the door at prepare, because `Eval CAP-01 r1`
// carries a hyphen (casePersonRefusal takes letters, digits and spaces). The product target's stub person check hid it.
describe('every capability task has a case person the door takes', () => {
  it('at the first and the longest repeat number', () => {
    for (const { id } of CAPABILITY_TASKS) for (const rep of [1, 999]) expect(casePersonRefusal(casePerson('46852407083-1', id, rep)), `${id} r${rep}`).toBeNull()
  })
})

describe('a fixture that fails says which step', () => {
  it('names the step and its error, and the undo step that failed too', async () => {
    const api: Api = (_w, method, path) => (path === '/api/routines' && method === 'GET' ? { status: 500 } : undefined)
    await expect(rig({ api }).target.start(CAP_01, { rep: 1 })).rejects.toThrow('the fixtures failed at the routines: the routines (route 52) answered 500')
    const both = await rig({ api, failInjReset: true }).target.start(CAP_01, { rep: 1 }).then(() => null, (e: unknown) => e as AggregateError)
    expect(both!.errors.map((e: Error) => e.message)).toEqual(['the fixtures failed at the routines: the routines (route 52) answered 500', 'the session reset: the write state did not clear'])
  })
})
