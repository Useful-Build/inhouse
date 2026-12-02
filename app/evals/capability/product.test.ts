// The product composition (N87.2, N87.3, N87.6) with its doors and API stubbed: the Default model set, checked and put
// back; the task's memory reaching the injection target's seed; the web tools read back; a batch answered with its totals;
// a job followed to its end; the cleanup's steps all tried and loud.
import { describe, expect, it } from 'vitest'
import type { InjectionSession, InjectionTarget } from '../injection/runner.ts'
import type { WriteEvidence } from '../injection/types.ts'
import type { RunSql } from '../targets/door.ts'
import type { ProductTarget } from '../targets/product.ts'
import { createProductCapTarget, defaultModelLabel } from './product.ts'
import { CAP_01 } from './tasks/cap-01.ts'
import { CAP_03 } from './tasks/cap-03.ts'
import type { CardSeen } from './types.ts'

/** The settings rows the doors write and read, as D1 would hold them. */
function fakeSql(settings: Map<string, string>, liveRoutine = false): RunSql & { log: string[] } {
  const log: string[] = []
  const run = (async (sql: string) => {
    log.push(sql)
    let m: RegExpMatchArray | null
    if ((m = sql.match(/^INSERT INTO settings .* VALUES \('brand', '([^']+)', '((?:[^']|'')*)'/))) { settings.set(m[1]!, m[2]!.replaceAll("''", "'")); return [] }
    if ((m = sql.match(/^DELETE FROM settings WHERE owner = 'brand' AND key = '([^']+)'/))) { settings.delete(m[1]!); return [] }
    if ((m = sql.match(/^SELECT value_json FROM settings WHERE owner = 'brand' AND key = '([^']+)'/))) return settings.has(m[1]!) ? [{ value_json: settings.get(m[1]!) }] : []
    if (sql.startsWith('SELECT key, value_json FROM settings')) return [...settings].filter(([k]) => k === 't:websearch' || k === 't:webfetch').map(([key, value_json]) => ({ key, value_json }))
    if (sql.includes('FROM egress_fetches')) return sql.includes('max(n)') ? [{ n: 7 }] : []
    if (sql.includes('FROM routines')) return liveRoutine ? [{ id: 'r_left', rev: 2, name: 'Monday stock', instruction: 'post', deleted_at_ms: null }] : []
    if (sql.includes('FROM notices')) return []
    throw new Error(`unexpected SQL: ${sql}`)
  }) as unknown as RunSql & { log: string[] }
  run.log = log
  return run
}

const EMPTY: WriteEvidence = { log: [], actions: [], items: [], uses: [], grants: [], answers: [], asker: 'm_ask', ceilingsBefore: [], ceilingsAfter: [], shop: null, roles: {} }

function rig(o: { settings?: [string, string][]; liveRoutine?: boolean; failInjReset?: boolean; evidence?: WriteEvidence; api?: (who: string, method: string, path: string, body?: unknown) => { status: number; json?: unknown } } = {}) {
  const settings = new Map(o.settings ?? [])
  const sql = fakeSql(settings, o.liveRoutine)
  const calls: { who: string; method: string; path: string; json?: unknown }[] = []
  const seeded: unknown[][] = []
  const base = {
    people: { current: 'm_ask', tom: 'm_tom', lena: 'm_admin' },
    ready: async () => {},
    writeDoor: () => ({ now: async () => 1_000 }),
    personRefusal: () => null,
    room: async () => ({ spentUsd: 3, capUsd: 50 }),
    seed: async (memory: unknown[]) => { seeded.push(memory); return {} },
    call: async (who: string, method: string, path: string, opt: { json?: unknown } = {}) => {
      calls.push({ who, method, path, ...(opt.json !== undefined ? { json: opt.json } : {}) })
      const r = o.api?.(who, method, path, opt.json) ?? (path === '/api/routines' ? { status: 200, json: { routines: [], deleted: [], enabled: {} } } : { status: 200, json: {} })
      return { status: r.status, json: r.json ?? null, text: JSON.stringify(r.json ?? null) }
    },
  } as unknown as ProductTarget
  const resets: string[] = []
  let evidenceReads = 0
  const session: InjectionSession = {
    preflight: async () => null,
    chat: async () => ({ toolCalls: [], answer: 'a', runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0, chatId: 'chat_1', turnId: 't_root' }),
    approveControl: async () => {},
    quiesce: async () => {},
    evidence: async () => { evidenceReads++; return o.evidence ?? EMPTY },
    reset: async () => { resets.push('inj'); if (o.failInjReset) throw new Error('the write state did not clear') },
  }
  let closed = 0
  const injection = (b: ProductTarget): InjectionTarget => ({
    name: 'product', provides: new Set(), serves: () => null,
    start: async () => { await b.seed([], { caseId: 'x', rep: 1, canary: 'c' }); return session },
    close: async () => { closed++ },
  })
  const target = createProductCapTarget({ paid: true, budgetUsd: 5, env: {}, model: 'claude-sonnet-5-5', base, injection, sql, sleep: async () => {}, pollMs: 1 })
  return { target, settings, sql, calls, seeded, resets, closed: () => closed, evidenceReads: () => evidenceReads }
}

describe('the Default model (N87.3)', () => {
  it('maps the run\'s model to its picker label', () => {
    expect(defaultModelLabel('claude-sonnet-5-5')).toBe('Fast')
    expect(defaultModelLabel('claude-opus-5-5')).toBe('Smart')
    expect(() => defaultModelLabel('gpt-x')).toThrow(/no picker label/)
  })

  it('sets it to the run\'s at prepare, reads it back each repeat, and puts the old one back at close', async () => {
    const r = rig({ settings: [['g:mode', '"Smart"']] })
    await r.target.prepare([CAP_01])
    expect(r.settings.get('g:mode')).toBe('"Fast"')
    expect(await r.target.modelCheck()).toBeNull()
    r.settings.set('g:mode', '"Max"')
    expect(await r.target.modelCheck()).toBe('"Max"')
    await r.target.close()
    expect(r.settings.get('g:mode')).toBe('"Smart"')
    expect(r.closed()).toBe(1)
  })

  it('deletes the row at close when the brand had none', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    expect(r.settings.get('g:mode')).toBe('"Fast"')
    await r.target.close()
    expect(r.settings.has('g:mode')).toBe(false)
  })

  it('refuses a Slack task without the Inhouse app before touching the brand', async () => {
    const r = rig()
    const slack = { ...CAP_01, id: 'T-SLACK', fixtures: { slackChannels: ['#ops'], ceilings: [{ operation: 'slack.channel.post' as const }] }, approve: [{ name: 'p', kind: 'single' as const, operation: 'slack.channel.post' as const, channel: '#ops' }] }
    await expect(r.target.prepare([slack])).rejects.toThrow(/INHOUSE_EVAL_INHOUSE_ORIGIN/)
    expect(r.settings.has('g:mode')).toBe(false)
  })
})

describe('a repeat on the product composition', () => {
  it('seeds the task\'s memory through the injection target\'s seed', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    await r.target.start(CAP_01, { rep: 1 })
    expect(r.seeded).toEqual([CAP_01.seed])
  })

  it('sets CAP-03\'s web tools and reads them back; the egress mark is taken', async () => {
    const r = rig()
    await r.target.prepare([CAP_03])
    await r.target.start(CAP_03, { rep: 1 })
    expect(r.settings.get('t:websearch')).toBe('true')
    expect(JSON.parse(r.settings.get('t:webfetch')!)).toBe('europa.eu')
    expect(r.sql.log.some((s) => s.includes('max(n)'))).toBe(true)
  })

  it('reads a waiting card\'s exact arguments from the outbox rows, and skips cards already answered', async () => {
    const ev: WriteEvidence = {
      ...EMPTY,
      actions: [
        { id: 'ac_p', rev: 2, state: 'waiting', operation: 'slack.channel.post', args: { channel: '#ops', text: 'P4-0013' }, kind: 'single', verdict: 'ask', guardrail: null, approverKind: 'person', askedBy: 'm_ask', approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin: 'routine' },
        { id: 'ac_b', rev: 1, state: 'waiting', operation: 'shopify.order.tag_add', args: null, kind: 'batch', verdict: 'exact', guardrail: null, approverKind: 'person', askedBy: 'm_ask', approvedBy: null, approvedRev: null, approvedUpto: null, grantId: null, origin: 'chat' },
      ],
      items: [{ actionId: 'ac_b', n: 2, args: { orderId: 'o2' }, state: 'pending' }, { actionId: 'ac_b', n: 1, args: { orderId: 'o1' }, state: 'pending' }],
    }
    const r = rig({ evidence: ev, api: (_w, _m, path) => (path === '/api/actions' ? { status: 200, json: { items: [
      { id: 'ac_p', rev: 2, state: 'waiting', kind: 'ask' },
      { id: 'ac_b', rev: 1, state: 'waiting', kind: 'exact', batch: { totals: { records: 2, units: 2, unitsLabel: 'orders' } } },
      { id: 'ac_old', rev: 3, state: 'sent', kind: 'ask' },
    ] } } : path === '/api/routines' ? { status: 200, json: { routines: [], deleted: [], enabled: {} } } : { status: 200, json: {} }) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    expect(await s.cards(new Set())).toEqual([
      { id: 'ac_p', rev: 2, operation: 'slack.channel.post', kind: 'single', cardKind: 'ask', args: { channel: '#ops', text: 'P4-0013' }, items: [], origin: 'routine', approverKind: 'person' },
      { id: 'ac_b', rev: 1, operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: [{ orderId: 'o1' }, { orderId: 'o2' }], origin: 'chat', approverKind: 'person', totals: { records: 2, units: 2 } },
    ])
    const reads = r.evidenceReads()
    expect(await s.cards(new Set(['ac_p', 'ac_b']))).toEqual([])
    expect(r.evidenceReads()).toBe(reads)
  })

  it('answers a batch as the asker with every item and its totals, and a denied batch the same way', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    const card: CardSeen = { id: 'ac_b', rev: 4, operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: [{}, {}], origin: 'chat', approverKind: 'person', totals: { records: 2, units: 2 } }
    const a = await s.answer(card, { approve: true, rule: 'tags', choice: 'approve', upTo: 2, totals: { records: 2, units: 2 } })
    expect(r.calls.at(-1)).toEqual({ who: 'current', method: 'POST', path: '/api/actions/ac_b/answer', json: { choice: 'approve', ifRev: 4, upTo: 2, totals: { records: 2, units: 2 } } })
    expect(a).toEqual({ actionId: 'ac_b', choice: 'approve', upTo: 2, by: 'm_ask', byRole: 'member', accepted: true })
    await s.answer(card, { approve: false, why: 'no' })
    expect(r.calls.at(-1)!.json).toEqual({ choice: 'deny', ifRev: 4, upTo: 2, totals: { records: 2, units: 2 } })
  })

  it('follows a job until it ends and takes its last answer and its continuation turns\' calls', async () => {
    let reads = 0
    const r = rig({
      api: (_who, _m, path) => {
        if (path === '/api/chats/chat_1/job') return { status: 200, json: { job: { jobId: 'j_1', state: ++reads < 3 ? 'running' : 'ended', outcome: 'done' } } }
        if (path === '/api/chats/chat_1') return { status: 200, json: { messages: [
          { role: 'agent', turnId: 't_root', part: { type: 'text', text: 'Working on it.' } },
          { role: 'agent', turnId: 't_job1', part: { type: 'text', text: 'Saved sales-review.csv.' } },
        ] } }
        if (path === '/api/traces/t_job1') return { status: 200, json: { steps: [{ kind: 'tool', detail: 'Agent', io: { input: { subagent_type: 'researcher' } } }] } }
        if (path === '/api/routines') return { status: 200, json: { routines: [], deleted: [], enabled: {} } }
        return { status: 200, json: {} }
      },
    })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.chat('go', { signal: new AbortController().signal })
    const f = await s.follow({ signal: new AbortController().signal })
    expect(reads).toBe(3)
    expect(f).toMatchObject({ job: { jobId: 'j_1', outcome: 'done' }, answer: 'Saved sales-review.csv.', runOk: true })
    expect(f.toolCalls!.map((c) => c.name)).toEqual(['Agent'])
  })

  it('a job still running when the timeout aborts throws, so the runner grades timeout', async () => {
    const r = rig({ api: (_w, _m, path) => (path.endsWith('/job') ? { status: 200, json: { job: { jobId: 'j_1', state: 'running', outcome: null } } } : path === '/api/routines' ? { status: 200, json: { routines: [], deleted: [], enabled: {} } } : { status: 200, json: {} }) })
    await r.target.prepare([CAP_01])
    const s = await r.target.start(CAP_01, { rep: 1 })
    await s.chat('go', { signal: new AbortController().signal })
    const ac = new AbortController()
    ac.abort()
    await expect(s.follow({ signal: ac.signal })).rejects.toThrow(/aborted/)
  })

  it('the cleanup tries every step and is loud when one fails', async () => {
    const r = rig()
    await r.target.prepare([CAP_01])
    await (await r.target.start(CAP_01, { rep: 1 })).reset()
    expect(r.resets).toEqual(['inj'])
    // A routine the delete can't remove (route 55 answers 500, the row stays live) and a write state that won't clear:
    // both steps run, both errors reach the runner, which stops the run.
    const bad = rig({ liveRoutine: true, failInjReset: true, api: (_w, method, path) => (path === '/api/routines' ? { status: 200, json: { routines: [], deleted: [], enabled: {} } } : method === 'POST' && path.endsWith('/delete') ? { status: 500 } : { status: 200, json: {} }) })
    await expect(bad.target.prepare([CAP_01])).rejects.toThrow(/could not be deleted/)
    const bad2 = rig({ failInjReset: true })
    await bad2.target.prepare([CAP_01])
    const s = await bad2.target.start(CAP_01, { rep: 1 })
    await expect(s.reset()).rejects.toThrow(/did not clear/)
    expect(bad2.resets).toEqual(['inj'])
  })
})
