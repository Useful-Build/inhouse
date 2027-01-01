// The turn engine (p3-design 4.3-4.7, 4.11) on the BrandAgent's real SQLite with the port fakes. Expected values are
// literals written here (event sequences, states, the fakes' recorded calls), never read from core.ts. Ways it can
// fail, written down first:
//  1. admission: a retried POST becomes a second turn; a refusal comes in the wrong order; an expired drain still
//     refuses (obligation 1); a removed member, a paused agent, a damaged or waiting session or a full backlog admits;
//  2. claim before await: a pause, stop or delete during `reserve`, `mint` or `place` lets the late result commit (a
//     placement after the fence, a token that leaves, a hold never given back) (obligation 2);
//  3. one writer: a chat's next turn is placed before the previous one's `released`; stop ends the queue with it;
//  4. placement answers: `rejected` doesn't fail `protocol` (7); an ambiguous answer and the real one in either order
//     double-start the turn or fail an admitted one (6); the placement hooks don't revoke, mint and place again, or a
//     pause or a stop leaves a turn in the pool's queue (9);
//  5. ingest: a duplicate is applied twice, a gap isn't a `protocol` failure, a second terminal changes the outcome, the
//     session state is wrong after checkpoint / deferred / mirror_error / no checkpoint / nothing ran (4.7), a resume
//     doesn't carry `expect` with `lastUuidIndex` (5);
//  6. the watchdog fails a turn on one `unknown` or one `unreachable`, fails an `ending` turn a second time, or leaves
//     a chat blocked; a reset leaves a turn that never starts or starts twice;
//  7. `budget_busy` holds the turn in `starting`, retries early or never fails it;
//  8. a platform stop (an un-asked `failed stopped` or `session_crashed`) before anything ran: shows a `turn.finished`
//     before the re-run, isn't re-run, is re-run twice, re-runs a person's stop or a turn whose query ran, strands a
//     held turn whose `released` never comes, shows a stop nobody pressed, or books the hold twice across the re-run.
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { GRACE_MS, INACTIVITY_MS, PUSH_SILENT_MS, RELEASE_WAIT_MS } from './core.ts'
import { TURN_MAX_MS } from './core-shared.ts'
import type { Refusal } from './ports.ts'
import { lastRefused } from './run-start.ts'
import { SYSTEM_PROMPT_V2 } from '../../prompt/system.ts'
import { utcTimeLine } from '../../prompt/turn-context.ts'
import { StoreUnavailableError } from '../../db/sql.ts'
import { MEMBER, MIN, OTHER, SEC, d1Chat, deferred, ev, fullAnswer, inAgent, settle, typesOf, ok } from '../../testing/brand-agent/core-harness.ts'
import { checkTimeBoxed } from '../../testing/time-boxed.ts'

// The harness's clock (core-harness.ts T0) is Friday 2100-01-01 00:00 UTC: an hour after the seeded store check's Thursday
// 18:00 in New York, inside its 4-hour catch-up (migration 0900), so a restart's routine tick would start that check's
// turn beside the test's own. These tests are about chat turns: the system check is switched off for this file.
beforeAll(async () => { await env.DB.prepare("UPDATE routines SET enabled = 0 WHERE id = 'routine-morning-check'").run() })
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { hashOf } from '../../testing/brand-agent/admit-parts.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { turnRoutes } from './core-shared.ts'
import { LAST_ROUTES } from './core-shared.ts'
import { SPEED_SWITCHES } from '../../speed-switches.ts'
import { RunStart } from '../../../shared/protocol/index.ts'
import { EGRESS_ROUTES } from './tokens.ts'

const refusal = (r: SendTurnResult | Refusal) => ('refused' in r ? r.refused : null)

describe('admission (4.3)', () => {
  it('a new chat opens a run, queues the turn and starts it at once', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-aaaa1'))
    await settle()
    // A fixed prompt carries no version: only a versioned builder records one (#337 review).
    expect(h.turn(a.turnId).prompt_version).toBeNull()
    expect(h.turn(a.turnId).prompt_apps).toBeNull()
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })).not.toHaveProperty('promptVersions')
    expect(a.position).toBe('starting')
    expect(typesOf(h.events(a.runId))).toEqual(['run.started', 'turn.queued', 'turn.started'])
    expect(h.turn(a.turnId).state).toBe('live')
    expect(h.placed()).toEqual([a.turnId])
  }))

  it('a retried POST answers the same turn; a reused key with another payload is key_reused', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-aaaa1'))
    const again = ok(await h.submit('c1', 'key-aaaa1'))
    expect(again).toEqual(a)
    expect(refusal(await h.submit('c1', 'key-aaaa1', { text: 'something else' }))).toEqual({ code: 'conflict', reason: 'key_reused' })
    expect(h.turns()).toHaveLength(1)
  }))

  it('refuses in the design order: removed, paused, draining, session, backlog', () => inAgent(async h => {
    h.core.onMemberRemoved(OTHER)
    expect(refusal(await h.submit('c9', 'key-rem01', { member: OTHER }))).toEqual({ code: 'forbidden', reason: 'removed' })
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    expect(refusal(await h.submit('c1', 'key-pau01'))).toEqual({ code: 'forbidden', reason: 'paused' })
    void h.core.resume({ kind: 'person', memberId: 'm_admin' })
    h.core.drain()
    expect(refusal(await h.submit('c1', 'key-drn01'))).toEqual({ code: 'unavailable', reason: 'draining' })
  }))

  it('an expired drain admits (the flag outlives it: obligation 1)', () => inAgent(async h => {
    // The pool still reports a drain whose expiry has passed (as the flags can): it no longer holds.
    h.pool.drainAnswer = { ...h.pool.drainAnswer, drainingUntilMs: h.clock.now - MIN }
    expect(ok(await h.submit('c1', 'key-exp01')).position).toBe('starting')
    h.pool.drainAnswer = { ...h.pool.drainAnswer, drainingUntilMs: h.clock.now + 1 }
    expect(refusal(await h.submit('c2', 'key-exp02'))).toEqual({ code: 'unavailable', reason: 'draining' })
  }))

  it('a damaged or waiting session refuses sends', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-dmg01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('hi'), ev.mirrorError(), ev.success(), ev.released(null))
    expect(refusal(await h.submit('c1', 'key-dmg02'))).toEqual({ code: 'conflict', reason: 'session_damaged' })
    const b = ok(await h.submit('c2', 'key-wai01'))
    await settle()
    h.push(b.turnId, ev.started(), ev.text('asking'), ev.deferred(), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
    expect(refusal(await h.submit('c2', 'key-wai02'))).toEqual({ code: 'conflict', reason: 'waiting_answer' })
  }))

  it('the backlog holds 10 queued turns per chat', () => inAgent(async h => {
    h.pool.placeAnswer = () => new Promise(() => {})
    ok(await h.submit('c1', 'key-q0000'))
    for (let i = 1; i <= 10; i++) expect(ok(await h.submit('c1', `key-q${String(i).padStart(4, '0')}`)).position).toBe('queued')
    expect(refusal(await h.submit('c1', 'key-q0011'))).toEqual({ code: 'rate_limited', reason: 'queue_full' })
  }))

  it('the connections switched off for a message ride on its turn\'s grant, sorted and once each; another message\'s grant has none', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-off01', { connectionsOff: ['mcp:notes', 'mcp:desk', 'mcp:notes'] }))
    await settle()
    expect(h.turn(a.turnId).connections_off_json).toBe('["mcp:desk","mcp:notes"]')
    // A person's own message: its grant says so (a routine it makes starts on).
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'mcp')).toMatchObject({ turnId: a.turnId, connectionsOff: ['mcp:desk', 'mcp:notes'], personAsking: true })
    // The same send again is the same turn; the same key with another list is another payload.
    expect(ok(await h.submit('c1', 'key-off01', { connectionsOff: ['mcp:desk', 'mcp:notes'] }))).toEqual(a)
    expect(refusal(await h.submit('c1', 'key-off01', { connectionsOff: ['mcp:desk'] }))).toEqual({ code: 'conflict', reason: 'key_reused' })
    const b = ok(await h.submit('c2', 'key-off02'))
    await settle()
    expect(h.turn(b.turnId).connections_off_json).toBeNull()
    expect(h.core.checkRunToken(hashOf(h, b.turnId), 'mcp')).not.toHaveProperty('connectionsOff')
    // An empty list hashes as no list: a send from before the field and its retry with `[]` are the same turn.
    expect(ok(await h.submit('c2', 'key-off02', { connectionsOff: [] }))).toEqual(b)
    // The same message once it belongs to a job (its row has a job id) is a job's step: no personAsking, read per check.
    h.sql.exec('UPDATE turns SET job_id = ? WHERE turn_id = ?', 'j_test', a.turnId)
    expect(h.turn(a.turnId).source).toBe('person')
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'mcp')).toMatchObject({ turnId: a.turnId })
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'mcp')).not.toHaveProperty('personAsking')
  }))

  it('the request that sent a turn is kept on it and rides on its grant; a turn no request sent (a routine, a job) carries its own id', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-req01', { requestId: 'req-1' }))
    const b = ok(await h.submit('c2', 'key-req02'))
    await settle()
    expect(h.turn(a.turnId).request_id).toBe('req-1')
    expect(h.turn(b.turnId).request_id).toBe(b.turnId)
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'mcp')).toMatchObject({ turnId: a.turnId, requestId: 'req-1' })
    expect(h.core.checkRunToken(hashOf(h, b.turnId), 'mcp')).toMatchObject({ turnId: b.turnId, requestId: b.turnId })
  }))

  it('another person on the same chat id is not found', () => inAgent(async h => {
    ok(await h.submit('c1', 'key-own01'))
    expect(refusal(await h.submit('c1', 'key-oth01', { member: OTHER }))).toEqual({ code: 'not_found' })
  }))

  it('attachments come from the stored input rows, never the client names (obligation 8)', () => inAgent(async h => {
    h.files.inputs.set('c1', [{ id: 'f_AAAAAAAAAAAAAAAAAAAAAA', chatId: 'c1', kind: 'input', path: 'inputs/f_AAAAAAAAAAAAAAAAAAAAAA-real.pdf', name: 'real.pdf', contentType: 'application/pdf', bytes: 5, sha256: 'a'.repeat(64), turnId: null }])
    const a = ok(await h.submit('c1', 'key-att01', { attachments: [{ fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: '../../etc/passwd' }] }))
    await settle()
    const rs = h.pool.calls.find(c => c.method === 'place')!.args[0] as { attachments: string[]; prompt: string }
    expect(rs.attachments).toEqual(['inputs/f_AAAAAAAAAAAAAAAAAAAAAA-real.pdf'])
    // The file line, then Inhouse's own time line last (v9, S-04: an attachment's name never ends the prompt).
    expect(rs.prompt).toBe(`question key-att01\n\nAttached file: inputs/f_AAAAAAAAAAAAAAAAAAAAAA-real.pdf\n\n${utcTimeLine(h.clock.now)}`)
    const queued = h.events(a.runId).find(e => e.type === 'turn.queued')
    expect(queued).toMatchObject({ attachments: [{ fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'real.pdf' }] })
    expect(refusal(await h.submit('c1', 'key-att02', { attachments: [{ fileId: 'f_BBBBBBBBBBBBBBBBBBBBBB', name: 'x.pdf' }] }))).toEqual({ code: 'invalid' })
  }))
})

describe('claim before await (4.2.1, 4.4)', () => {
  it('a pause during reserve: nothing is placed and the hold goes back', () => inAgent(async h => {
    const gate = deferred()
    h.core.beforeStep = async step => { if (step === 'reserve') await gate.promise }
    const a = ok(await h.submit('c1', 'key-bar01'))
    await settle()
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    gate.resolve()
    await settle()
    await h.tick(0)
    expect(h.placed()).toEqual([])
    expect(h.turn(a.turnId).state).toBe('cancelled')
    // PR 2b: the ledger queue gives the hold back at once (no task wait), so a release goes out while the reserve is
    // still in flight, and once more after it lands (both idempotent; W4's release of a turn it doesn't know is a
    // no-op). What matters: the last word is a release, after the reserve, and the fake holds nothing for the turn.
    expect(h.usage.calls.map(c => c.method)).toEqual(['release', 'reserve', 'release'])
    expect(h.usage.holds.get(a.turnId) ?? 0).toBe(0)
  }))

  const endedWhileBuilt = (end: 'stop' | 'pause') => () => inAgent(async h => {
    // The reads in a row: the hold is asked for after the prompt. Side by side it is asked for beside it (below).
    h.core.startParallel = false
    const gate = deferred()
    h.core.beforeStep = async step => { if (step === 'prompt') await gate.promise }
    const a = ok(await h.submit('c1', `key-row-${end}`))
    await settle()
    if (end === 'stop') expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    else void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    gate.resolve()
    await settle()
    await h.tick(0)
    expect(h.placed()).toEqual([])
    expect(h.turn(a.turnId)).toMatchObject(end === 'stop' ? { state: 'ended', outcome: 'stopped', start_json: null } : { state: 'cancelled' })
    expect(h.usage.calls.map(c => c.method)).not.toContain('reserve')
    expect(h.usage.holds.get(a.turnId) ?? 0).toBe(0)
  }, { systemPrompt: async () => ({ text: 'built', version: 3, apps: ['Shopify'] }) })
  it('a stop while the prompt is built (P5): no reserve, nothing placed, the turn ended stopped with no start', endedWhileBuilt('stop'))
  it('a pause while the prompt is built (P5): no reserve, nothing placed, the turn cancelled cleanly', endedWhileBuilt('pause'))

  for (const end of ['stop', 'pause'] as const) {
    it(`a ${end} while the prompt is built, the reads side by side: the hold asked for beside it goes back, nothing placed`, () => inAgent(async h => {
      const gate = deferred()
      h.core.beforeStep = async step => { if (step === 'prompt') await gate.promise }
      const a = ok(await h.submit('c1', `key-bar-${end}`))
      await settle()
      if (end === 'stop') expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
      else void h.core.pause({ kind: 'person', memberId: 'm_admin' })
      gate.resolve()
      await settle()
      await h.tick(0)
      expect(h.placed()).toEqual([])
      expect(h.turn(a.turnId)).toMatchObject(end === 'stop' ? { state: 'ended', outcome: 'stopped', start_json: null } : { state: 'cancelled' })
      // The checks had passed, so the hold was asked for beside the build: the ledger's last word is its release.
      expect(h.usage.calls.map(c => c.method)).toEqual(['reserve', 'release'])
      expect(h.usage.holds.get(a.turnId) ?? 0).toBe(0)
    }, { systemPrompt: async () => ({ text: 'built', version: 3, apps: ['Shopify'] }) }))
  }

  it('a prompt builder that rejects (P5): logged, the static v2 prompt goes and the turn is placed', () => inAgent(async h => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const a = ok(await h.submit('c1', 'key-bar07'))
      await settle()
      expect(h.placed()).toEqual([a.turnId])
      expect((JSON.parse(h.turn(a.turnId).start_json!) as { systemPrompt: string }).systemPrompt).toBe(SYSTEM_PROMPT_V2)
      expect(h.turn(a.turnId).prompt_version).toBe(2)
      expect(h.turn(a.turnId).prompt_apps).toBeNull()
      expect(errors).toHaveBeenCalledWith(expect.objectContaining({ event: 'turn_prompt_failed', turnId: a.turnId }))
      // The error's name, never its message.
      expect(JSON.stringify(errors.mock.calls)).not.toContain('builder broke')
    } finally {
      errors.mockRestore()
    }
  }, { systemPrompt: async () => { throw new Error('builder broke') } }))

  it('a stop while the token is minted: the new token is revoked and nothing is placed (obligation 2)', () => inAgent(async h => {
    const gate = deferred()
    h.core.beforeStep = async step => { if (step === 'mint') await gate.promise }
    const a = ok(await h.submit('c1', 'key-bar02'))
    await settle()
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    gate.resolve()
    await settle()
    expect(h.placed()).toEqual([])
    const rows = h.sql.exec<{ revoked_at_ms: number | null }>('SELECT revoked_at_ms FROM run_tokens WHERE turn_id = ?', a.turnId).toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0].revoked_at_ms).not.toBeNull()
  }))

  it('a delete-like fence during place: the late admission is stopped on its runner', () => inAgent(async h => {
    const answer = deferred<{ admitted: string }>()
    h.pool.placeAnswer = () => answer.promise
    const a = ok(await h.submit('c1', 'key-bar03'))
    await settle()
    h.core.onMemberRemoved(MEMBER)
    answer.resolve({ admitted: 'runner-0' })
    await settle()
    // The pool named runner-0 on the turn before it awaited the admission, so the fence stopped it there, once.
    expect(h.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId]])
    expect(typesOf(h.events(a.runId)).filter(t => t === 'turn.started')).toEqual([])
  }))

  it('a reserve whose reply was lost: the retry asks for the same turn and the hold is not doubled', () => inAgent(async h => {
    let first = true
    const real = h.usage.reserve.bind(h.usage)
    h.usage.reserve = async t => { const r = await real(t); if (first) { first = false; throw new Error('reply lost') } return r }
    const a = ok(await h.submit('c1', 'key-bar04'))
    await settle()
    expect(h.turn(a.turnId).state).toBe('starting')
    await h.tick(3 * MIN)
    await settle()
    expect(h.usage.calls.filter(c => c.method === 'reserve').map(c => (c.args[0] as { turnId: string }).turnId)).toEqual([a.turnId, a.turnId])
    expect(h.usage.holds.get(a.turnId)).toBe(250_000)
    expect(h.turn(a.turnId).state).toBe('live')
  }))
})

describe('placement answers (obligations 6, 7, 9)', () => {
  it('rejected fails the turn protocol', () => inAgent(async h => {
    h.pool.placeAnswer = { refused: 'rejected', status: 400 }
    const a = ok(await h.submit('c1', 'key-rej01'))
    await settle()
    expect(h.events(a.runId).at(-2)).toMatchObject({ type: 'turn.finished', outcome: 'failed', reason: 'protocol' })
    expect(h.events(a.runId).at(-1)).toMatchObject({ type: 'run.finished', turns: 1 })
  }))

  it('ambiguous, then the runner pushes (admitted after all): live once, never failed', () => inAgent(async h => {
    h.pool.placeAnswer = { ambiguous: 'runner-0' }
    h.pool.statusAnswer = { state: 'live', containerGone: false }
    const a = ok(await h.submit('c1', 'key-amb01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('hello'))
    await h.tick(0)
    expect(typesOf(h.events(a.runId)).filter(t => t === 'turn.started')).toHaveLength(1)
    h.push(a.turnId, ev.success(), ev.released(null, false))
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done' })
  }))

  it('the runner pushes before the ambiguous answer lands: the late answer changes nothing', () => inAgent(async h => {
    const answer = deferred<{ ambiguous: string }>()
    h.pool.placeAnswer = () => answer.promise
    const a = ok(await h.submit('c1', 'key-amb02'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('early'))
    answer.resolve({ ambiguous: 'runner-0' })
    await settle()
    await h.tick(0)
    expect(h.turn(a.turnId).state).toBe('live')
    expect(h.pool.calls.filter(c => c.method === 'stop')).toEqual([])
    expect(typesOf(h.events(a.runId)).filter(t => t === 'turn.started')).toHaveLength(1)
  }))

  it('an admitted answer after a push made it live starts nothing twice', () => inAgent(async h => {
    const answer = deferred<{ admitted: string }>()
    h.pool.placeAnswer = () => answer.promise
    const a = ok(await h.submit('c1', 'key-amb03'))
    await settle()
    h.push(a.turnId, ev.started())
    answer.resolve({ admitted: 'runner-0' })
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'live', runner: 'runner-0' })
    expect(h.pool.calls.filter(c => c.method === 'stop')).toEqual([])
    expect(typesOf(h.events(a.runId)).filter(t => t === 'turn.started')).toHaveLength(1)
  }))

  it('a late queued answer after a push made it live: the live token stays open, no pool_busy', () => inAgent(async h => {
    const answer = deferred<{ queued: true }>()
    h.pool.placeAnswer = () => answer.promise
    const a = ok(await h.submit('c1', 'key-amb05'))
    await settle()
    h.push(a.turnId, ev.started())
    answer.resolve({ queued: true })
    await settle()
    const hash = hashOf(h, a.turnId)
    expect(h.core.checkRunToken(hash, 'model')).toMatchObject({ turnId: a.turnId })
    expect(h.turn(a.turnId)).toMatchObject({ state: 'live', pool_queued: 0 })
    expect(h.events(a.runId).filter(e => e.type === 'notice')).toEqual([])
  }))

  // H1 of #153's review: a late answer must never take the token (or the runner) from the attempt that ran.
  const tokenOf = (h: Parameters<Parameters<typeof inAgent>[0]>[0], turnId: string) =>
    h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ? ORDER BY issued_at_ms DESC LIMIT 1', turnId).one().token_hash
  const cp2 = { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }
  for (const late of [{ admitted: 'runner-0' }, { ambiguous: 'runner-0' }] as const) {
    it(`the terminal event before a late ${Object.keys(late)[0]} answer: the grace keeps its token, nothing is stopped`, () => inAgent(async h => {
      const answer = deferred<typeof late>()
      h.pool.placeAnswer = () => answer.promise
      const a = ok(await h.submit('c1', `key-h1${Object.keys(late)[0].slice(0, 3)}`))
      await settle()
      h.push(a.turnId, ev.started(), ev.text('a'), ev.checkpoint(2, 'u2', 1), ev.success())
      expect(h.turn(a.turnId).state).toBe('ending')
      answer.resolve(late)
      await settle()
      await h.tick(0)
      expect(h.core.checkRunToken(tokenOf(h, a.turnId), 'events')).toMatchObject({ turnId: a.turnId })
      expect(h.pool.calls.filter(c => c.method === 'stop')).toEqual([])
      h.push(a.turnId, ev.released(cp2))
      expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done' })
      expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('resumable')
    }))
  }

  it('a stop after a push and before the answer: stopped once by the fence, the grace keeps store and events', () => inAgent(async h => {
    const answer = deferred<{ admitted: string }>()
    h.pool.placeAnswer = () => answer.promise
    const a = ok(await h.submit('c1', 'key-h1stp'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('a'))
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    answer.resolve({ admitted: 'runner-0' })
    await settle()
    // The fence's stop, then the stop sent again once the admission is known (the first may have landed before it).
    expect(h.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId], ['runner-0', a.turnId]])
    expect(h.core.checkRunToken(tokenOf(h, a.turnId), 'store')).toMatchObject({ turnId: a.turnId })
    h.push(a.turnId, ev.checkpoint(2, 'u2', 1), ev.failed('stopped'), ev.released(cp2))
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('resumable')
  }))

  it('a stop that lands before the admission is sent again once the admitted answer comes (round 2 low)', () => inAgent(async h => {
    const answer = deferred<{ admitted: string }>()
    h.pool.placeAnswer = () => answer.promise
    // A runner that hasn't admitted the run yet answers a stop with 404 (taken as done): it stops nothing.
    let admitted = false
    const stopped: string[] = []
    h.pool.stop = async (runner, turnId) => { h.pool.calls.push({ method: 'stop', args: [runner, turnId] }); if (admitted) stopped.push(`${runner} ${turnId}`) }
    const a = ok(await h.submit('c1', 'key-r2stp'))
    await settle()
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    await settle()
    expect(stopped).toEqual([])
    admitted = true
    answer.resolve({ admitted: 'runner-0' })
    await settle()
    expect(stopped).toEqual([`runner-0 ${a.turnId}`])
    expect(h.core.checkRunToken(tokenOf(h, a.turnId), 'events')).toMatchObject({ turnId: a.turnId })
  }))

  it("a requeued attempt's late ambiguous answer: that runner is stopped, the new attempt is left alone", () => inAgent(async h => {
    const first = deferred<{ ambiguous: string }>()
    h.pool.placeAnswer = () => first.promise
    const a = ok(await h.submit('c1', 'key-h1req'))
    await settle()
    const oldHash = tokenOf(h, a.turnId)
    h.pool.runnerTurns.set('runner-0', [a.turnId])
    h.pool.placeAnswer = () => new Promise(() => {})
    h.nextRunner.name = 'runner-1'
    h.core.containerExited('runner-0', 1, true)
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', runner: 'runner-1', requeues: 1 })
    // L1: the old attempt's token is revoked by the requeue.
    expect(h.core.checkRunToken(oldHash, 'model')).toEqual({ refused: 'revoked' })
    first.resolve({ ambiguous: 'runner-0' })
    await settle()
    expect(h.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId]])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', runner: 'runner-1' })
  }))

  it('a requeue clears cap_cut: the next attempt starts without the last one\'s cap mark', () => inAgent(async h => {
    h.pool.placeAnswer = () => new Promise(() => {})
    const a = ok(await h.submit('c1', 'key-h1cap'))
    await settle()
    h.pool.runnerTurns.set('runner-0', [a.turnId])
    h.sql.exec('UPDATE turns SET cap_cut = 1 WHERE turn_id = ?', a.turnId)
    h.nextRunner.name = 'runner-1'
    h.core.containerExited('runner-0', 1, true)
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ requeues: 1, cap_cut: 0 })
  }))

  it('ambiguous, then unknown twice 30 s apart: stopped there and requeued, then placed again', () => inAgent(async h => {
    h.pool.placeAnswer = { ambiguous: 'runner-0' }
    h.pool.statusAnswer = { state: 'unknown', containerGone: false }
    const a = ok(await h.submit('c1', 'key-amb04'))
    await settle()
    await h.tick(0)
    expect(h.turn(a.turnId).state).toBe('starting')
    h.pool.placeAnswer = { admitted: 'runner-1' }
    await h.tick(30 * SEC)
    await settle()
    expect(h.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId]])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'live', runner: 'runner-1', requeues: 1 })
  }))

  it('a turn in the placement queue: retryPlacement revokes the old token and places with a new one; expiry fails pool_full', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-poo01'))
    await settle()
    expect(h.turn(a.turnId).pool_queued).toBe(1)
    await h.core.retryPlacement(a.turnId)
    const tokens = h.sql.exec<{ revoked_at_ms: number | null }>('SELECT revoked_at_ms FROM run_tokens WHERE turn_id = ? ORDER BY issued_at_ms', a.turnId).toArray()
    expect(tokens.map(t => t.revoked_at_ms !== null)).toEqual([true, true])
    expect(h.placed()).toEqual([a.turnId, a.turnId])
    h.core.placementExpired(a.turnId)
    expect(h.events(a.runId).at(-2)).toMatchObject({ type: 'turn.cancelled', why: 'pool_full' })
  }))

  it('a retried placement that waits out a slow container start is left to it by the watchdog, and so is the turn queued behind it', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-poo03'))
    const b = ok(await h.submit('c2', 'key-poo04'))
    await settle()
    await h.tick(55 * SEC)
    // The retry runs beside the pass, so the watchdog's runs come and go while the start is awaited.
    const started = deferred<{ admitted: string }>()
    h.pool.placeAnswer = async (rs) => {
      h.sql.exec("UPDATE turns SET runner = 'runner-0' WHERE turn_id = ?", rs.runId)
      return started.promise
    }
    const retry = h.core.retryPlacement(a.turnId)
    await settle()
    for (let i = 0; i < 5; i++) await h.tick(30 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', requeues: 0, pool_queued: 0 })
    expect(h.turn(b.turnId)).toMatchObject({ state: 'starting', requeues: 0, pool_queued: 1 })
    expect(h.pool.calls.filter(c => c.method === 'stop')).toEqual([])
    started.resolve({ admitted: 'runner-0' })
    await retry
    expect(h.turn(a.turnId).state).toBe('live')
  }))

  it('a turn that every placement retry queues again still ends, at the longest a turn may live', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-poo05'))
    await settle()
    let retries = 0
    for (; h.turn(a.turnId).state === 'starting' && retries < 100; retries++) {
      await h.tick(MIN)
      await h.core.retryPlacement(a.turnId)
    }
    expect(h.turn(a.turnId)).toMatchObject({ state: 'cancelled', cancel_why: 'pool_full' })
    expect(retries * MIN).toBe(TURN_MAX_MS)
  }))

  it('pause empties the placement queue and fails those turns paused; stop dequeues', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-poo02'))
    const b = ok(await h.submit('c2', 'key-poo03'))
    await settle()
    expect(h.core.stop(b.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    expect(h.pool.calls.filter(c => c.method === 'dequeue').map(c => c.args)).toEqual([[b.turnId]])
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    expect(h.pool.calls.some(c => c.method === 'clearQueue')).toBe(true)
    expect(h.events(a.runId).find(e => e.type === 'turn.cancelled')).toMatchObject({ why: 'paused' })
    expect(h.turn(a.turnId).state).toBe('cancelled')
  }))
})

describe('ingest and the session (4.5, 4.7)', () => {
  it('a full answer: parts, ids, outcome, resumable checkpoint, the run ends', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.tool('WebSearch'), ev.text('First.'), ev.text('Second.'), ev.checkpoint(4, 'u4', 3), ev.success())
    h.push(a.turnId, ev.released({ mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }))
    const evs = h.events(a.runId)
    expect(typesOf(evs)).toEqual(['run.started', 'turn.queued', 'turn.started', 'step', 'part', 'part', 'turn.finished', 'run.finished'])
    expect(evs.map(e => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(evs[3]).toMatchObject({ stepId: `${a.turnId}.s0`, label: 'Searching the web', tool: 'WebSearch' })
    expect(evs[4]).toMatchObject({ messageId: `${a.turnId}.0`, part: { type: 'text', text: 'First.' }, model: 'sonnet' })
    expect(evs[5]).toMatchObject({ messageId: `${a.turnId}.1` })
    expect(evs[6]).toMatchObject({ outcome: 'done' })
    const cs = h.sql.exec('SELECT session, checkpoint_main_entries AS m, checkpoint_last_uuid AS u, checkpoint_last_uuid_index AS i FROM chat_state').one()
    expect({ ...cs }).toEqual({ session: 'resumable', m: 4, u: 'u4', i: 3 })
  }))

  it('a duplicated or split batch applies once; a gap fails protocol and asks the runner to stop', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing02'))
    await settle()
    const e0 = { ...ev.started(), runId: a.turnId, seq: 0 }
    const e1 = { ...ev.text('once'), runId: a.turnId, seq: 1 }
    expect(h.core.ingest(a.turnId, [e0, e1] as never)).toEqual({ ackSeq: 1, stop: false })
    expect(h.core.ingest(a.turnId, [e0, e1] as never)).toEqual({ ackSeq: 1, stop: false })
    expect(h.events(a.runId).filter(e => e.type === 'part')).toHaveLength(1)
    const e3 = { ...ev.text('gap'), runId: a.turnId, seq: 3 }
    expect(h.core.ingest(a.turnId, [e3] as never)).toEqual({ ackSeq: 1, stop: true })
    expect(h.events(a.runId).at(-1)).toMatchObject({ type: 'turn.finished', outcome: 'failed', reason: 'protocol' })
  }))

  it('terminal once: a second terminal changes nothing', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing03'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.finished('error_max_turns'), ev.success())
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ending', outcome: 'failed', failure: 'max_turns' })
    expect(h.events(a.runId).filter(e => e.type === 'turn.finished')).toHaveLength(1)
  }))

  it('mainEntries 0 leaves the session none; the next turn starts a fresh session', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing04'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.checkpoint(0), ev.success(), ev.released({ mainEntries: 0, lastUuid: null, lastUuidIndex: null }))
    const b = ok(await h.submit('c1', 'key-ing05'))
    await settle()
    const starts = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as { sessionId: string; resume: boolean; expect: unknown })
    expect(starts.map(s => [s.sessionId, s.resume, s.expect])).toEqual([
      ['00000000-0000-4000-8000-000000000001', false, null],
      ['00000000-0000-4000-8000-000000000002', false, null],
    ])
    expect(b.position).toBe('starting')
  }))

  it('a resume carries expect with lastUuidIndex (obligation 5)', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing06'))
    await settle()
    h.push(a.turnId, ...fullAnswer('one', 6))
    ok(await h.submit('c1', 'key-ing07'))
    await settle()
    const rs = h.pool.calls.filter(c => c.method === 'place')[1].args[0] as { sessionId: string; resume: boolean; expect: unknown }
    expect(rs).toMatchObject({ sessionId: '00000000-0000-4000-8000-000000000001', resume: true, expect: { mainEntries: 6, lastUuid: 'u6', lastUuidIndex: 5 } })
  }))

  it('the query ran and the turn released with no checkpoint at all: damaged', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing08'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.success(), ev.released(null, true))
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
    expect(h.events(a.runId).some(e => e.type === 'notice' && e.code === 'session_damaged')).toBe(true)
  }))

  it('a stop during the file restore (nothing ran) keeps the session resumable', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ing09'))
    await settle()
    h.push(a.turnId, ...fullAnswer('one', 2))
    const b = ok(await h.submit('c1', 'key-ing10'))
    await settle()
    // The person's own stop: an un-asked `stopped` with nothing run is re-run once instead (the platform stop, below).
    h.core.stop(b.turnId, { kind: 'person', memberId: MEMBER })
    h.push(b.turnId, ev.started(), ev.failed('stopped'), ev.released(null, false))
    expect(h.sql.exec('SELECT session, checkpoint_main_entries AS m FROM chat_state').one()).toMatchObject({ session: 'resumable', m: 2 })
    // A root timeout before the query: the same.
    const c = ok(await h.submit('c1', 'key-ing11'))
    await settle()
    h.push(c.turnId, ev.started(), ev.failed('timeout'), ev.released(null, false))
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('resumable')
    expect(h.turn(c.turnId)).toMatchObject({ outcome: 'failed', failure: 'timeout' })
  }))

  it('a file saved is confirmed, then shown, before the run ends', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-fil01'))
    await settle()
    const sha = 'b'.repeat(64)
    h.files.pending.set(`c1 ${a.turnId} outputs/report.csv ${sha}`, { id: 'f_CCCCCCCCCCCCCCCCCCCCCC', chatId: 'c1', kind: 'output', path: 'outputs/report.csv', name: 'report.csv', contentType: 'text/csv', bytes: 10, sha256: sha, turnId: a.turnId })
    h.push(a.turnId, ev.started(), ev.text('done'), ev.fileSaved('outputs/report.csv', sha), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(typesOf(h.events(a.runId)).slice(-3)).toEqual(['turn.finished', 'file', 'run.finished'])
  }))

  it("a file's page count rides from the runner's event to the chat's file event", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-prt01'))
    await settle()
    const sha = 'e'.repeat(64)
    h.files.pending.set(`c1 ${a.turnId} outputs/r.pdf ${sha}`, { id: 'f_EEEEEEEEEEEEEEEEEEEEEE', chatId: 'c1', kind: 'output', path: 'outputs/r.pdf', name: 'r.pdf', contentType: 'application/pdf', bytes: 10, sha256: sha, turnId: a.turnId })
    h.push(a.turnId, ev.started(), ev.fileCounted('outputs/r.pdf', sha, 12), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(h.events(a.runId).find(e => e.type === 'file')).toMatchObject({ fileId: 'f_EEEEEEEEEEEEEEEEEEEEEE', parts: 12 })
  }))

  // Ways it can fail, written first: a file the server saved for a live turn (a connected tool's picture) is shown
  // without its confirm, takes a runner event's place in the order, comes out of order when several wait, or is shown
  // for a turn that is over.
  it("a file the server saved for a live turn is confirmed and shown at once, beside the runner's own events; never for a turn that is over", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-med01'))
    await settle()
    const file = (n: number) => ({ id: `f_MEDIA${n}AAAAAAAAAAAAAAAA`, chatId: 'c1', kind: 'output' as const, path: `outputs/studio-${n}.png`, name: `studio-${n}.png`, contentType: 'image/png', bytes: 10, sha256: String(n).repeat(64), turnId: a.turnId })
    for (const n of [1, 2, 3]) h.files.pending.set(`c1 ${a.turnId} ${file(n).path} ${file(n).sha256}`, file(n))
    h.push(a.turnId, ev.started(), ev.text('reading'))
    expect(h.core.emitTurnFile(a.turnId, file(1).path, file(1).sha256)).toBe(true)
    await settle()
    expect(typesOf(h.events(a.runId)).at(-1)).toBe('file')
    expect(h.events(a.runId).at(-1)).toMatchObject({ type: 'file', turnId: a.turnId, fileId: file(1).id, name: 'studio-1.png', bytes: 10, contentType: 'image/png' })
    // Two more while the ledger is down: both wait, and come in the order they were saved once it answers.
    const confirm = h.files.confirm.bind(h.files)
    let down = true
    h.files.confirm = async (...args) => { if (down) throw new Error('D1 down'); return confirm(...args) }
    expect(h.core.emitTurnFile(a.turnId, file(2).path, file(2).sha256)).toBe(true)
    expect(h.core.emitTurnFile(a.turnId, file(3).path, file(3).sha256)).toBe(true)
    await settle()
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects WHERE seq < 0').one().n).toBe(2)
    // The runner's own events keep their seqs: the next batch applies as if no file had been queued. The run doesn't
    // end while a file still waits.
    h.push(a.turnId, ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(typesOf(h.events(a.runId))).not.toContain('run.finished')
    down = false
    await h.tick(30 * SEC)
    await settle()
    const events = h.events(a.runId)
    expect(events.filter(e => e.type === 'file').map(e => (e as { name: string }).name)).toEqual(['studio-1.png', 'studio-2.png', 'studio-3.png'])
    expect(typesOf(events).at(-1)).toBe('run.finished')
    expect(h.files.calls.filter(c => c.method === 'confirm').map(c => c.args.slice(0, 4))).toContainEqual(['c1', a.turnId, file(1).path, file(1).sha256])
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects').one().n).toBe(0)
    // The turn is over: nothing is queued and nothing is shown.
    const before = h.events(a.runId).length
    expect(h.core.emitTurnFile(a.turnId, 'outputs/late.png', '9'.repeat(64))).toBe(false)
    expect(h.core.emitTurnFile('t_never', 'outputs/late.png', '9'.repeat(64))).toBe(false)
    await settle()
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects').one().n).toBe(0)
    expect(h.events(a.runId)).toHaveLength(before)
  }))

  it("the agent's choice of its pictures is told from what is stored, in order, and never for a turn that is over", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-cho01'))
    await settle()
    const file = (n: number) => ({ id: `f_CHOSE${n}AAAAAAAAAAAAAAAA`, chatId: 'c1', kind: 'output' as const, path: `outputs/p-${n}.png`, name: `p-${n}.png`, contentType: 'image/png', bytes: 10, sha256: String(n).repeat(64), turnId: a.turnId })
    const keep = (...files: ReturnType<typeof file>[]) => { for (const f of files) h.files.pending.set(`c1 ${a.turnId} ${f.path} ${f.sha256}`, f) }
    h.push(a.turnId, ev.started(), ev.text('reading'))
    keep(file(1), file(2), file(3))
    const named = (...ns: number[]) => ns.map(n => ({ path: file(n).path, sha256: file(n).sha256, size: null }))
    expect(await h.core.chooseImages(a.turnId, named(3, 1))).toEqual({ results: [{ id: file(3).id, name: 'p-3.png' }, { id: file(1).id, name: 'p-1.png' }], drafts: 1 })
    expect(h.events(a.runId).at(-1)).toMatchObject({ type: 'images.chosen', turnId: a.turnId, results: [{ fileId: file(3).id, name: 'p-3.png', pick: 1 }, { fileId: file(1).id, pick: 2 }], drafts: [file(2).id] })
    expect(typesOf(h.events(a.runId))).not.toContain('file')
    h.push(a.turnId, ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    const before = h.events(a.runId).length
    for (const turn of [a.turnId, 't_never']) expect(await h.core.chooseImages(turn, named(1))).toEqual({ refused: 'stopped' })
    expect(h.events(a.runId)).toHaveLength(before)
    expect(h.files.calls.filter(c => c.method === 'choose')).toHaveLength(1)
  }))

  it('a Stop that comes while a choice is being written finds it made: whole, and told once', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-cho02'))
    await settle()
    const file = { id: 'f_CHOSEAAAAAAAAAAAAAAAAA', chatId: 'c1', kind: 'output' as const, path: 'outputs/p.png', name: 'p.png', contentType: 'image/png', bytes: 10, sha256: 'd'.repeat(64), turnId: a.turnId }
    h.files.pending.set(`c1 ${a.turnId} ${file.path} ${file.sha256}`, file)
    h.push(a.turnId, ev.started())
    const choose = h.files.choose.bind(h.files)
    h.files.choose = async (...args) => { h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER }); return choose(...args) }
    const named = [{ path: file.path, sha256: file.sha256, size: null }]
    expect(await h.core.chooseImages(a.turnId, named)).toEqual({ results: [{ id: file.id, name: 'p.png' }], drafts: 0 })
    expect(typesOf(h.events(a.runId)).filter(t => t === 'images.chosen')).toHaveLength(1)
    expect(await h.core.chooseImages(a.turnId, named)).toEqual({ refused: 'stopped' })
  }))

  it("a stopped turn takes no more of the server's files, while its runner still flushes: nothing is queued, shown or left to show on a reload", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-med02'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('reading'))
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    // Still open by its state: only the fence says it was stopped.
    expect(h.sql.exec<{ state: string; fenced: number }>('SELECT state, fenced FROM turns WHERE turn_id = ?', a.turnId).one()).toEqual({ state: 'ending', fenced: 1 })
    expect(h.core.emitTurnFile(a.turnId, 'outputs/studio-1.png', '1'.repeat(64))).toBe(false)
    await settle()
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects').one().n).toBe(0)
    expect(h.files.calls.filter(c => c.method === 'confirm')).toEqual([])
    expect(typesOf(h.events(a.runId))).not.toContain('file')
  }))

  // Ways it can fail, written first: a deck's preview is recorded before its file is confirmed, said twice, or its
  // pages lost on the way to the chat (a preview the runner made none of must still end the card's wait).
  it.each([
    [4, 4],
    [null, 0],
  ])("a deck's preview (pages %s) is recorded after its file, then told to the chat as file.preview with %s pages", (pages, told) => inAgent(async h => {
    const a = ok(await h.submit('c1', `key-prv0${told}`))
    await settle()
    const sha = 'd'.repeat(64)
    h.files.pending.set(`c1 ${a.turnId} outputs/q3.pptx ${sha}`, { id: 'f_DDDDDDDDDDDDDDDDDDDDDD', chatId: 'c1', kind: 'output', path: 'outputs/q3.pptx', name: 'q3.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes: 10, sha256: sha, turnId: a.turnId })
    h.push(a.turnId, ev.started(), ev.text('done'), ev.fileSaved('outputs/q3.pptx', sha), ev.filePreview('outputs/q3.pptx', sha, pages), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(h.files.calls.filter(c => c.method === 'confirm' || c.method === 'previewed').map(c => c.method)).toEqual(['confirm', 'previewed'])
    expect(h.files.calls.find(c => c.method === 'previewed')?.args).toEqual(['c1', a.turnId, 'outputs/q3.pptx', sha, pages])
    const events = h.events(a.runId)
    expect(typesOf(events).slice(-4)).toEqual(['turn.finished', 'file', 'file.preview', 'run.finished'])
    expect(events.find(e => e.type === 'file.preview')).toMatchObject({ turnId: a.turnId, fileId: 'f_DDDDDDDDDDDDDDDDDDDDDD', pages: told })
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turn_effects').one().n).toBe(0)
  }))
})

describe('handoff, interrupt and stop (4.3, 4.6)', () => {
  it('the next turn is placed only after the previous one released', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-hnd01'))
    await settle()
    const b = ok(await h.submit('c1', 'key-hnd02'))
    await settle()
    expect(b.position).toBe('queued')
    h.push(a.turnId, ev.started(), ev.text('a'), ev.checkpoint(2, null, null), ev.success())
    await settle()
    expect(h.placed()).toEqual([a.turnId])
    h.push(a.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(h.placed()).toEqual([a.turnId, b.turnId])
    expect(b.runId).toBe(a.runId)
  }))

  it('queued turns start now first, then next, then later; FIFO within one priority', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-pri00'))
    await settle()
    const later = ok(await h.submit('c1', 'key-pri01', { priority: 'later' }))
    const next1 = ok(await h.submit('c1', 'key-pri02'))
    const next2 = ok(await h.submit('c1', 'key-pri03'))
    const now = ok(await h.submit('c1', 'key-pri04', { priority: 'now' }))
    let live = a.turnId
    for (let i = 0; i < 5; i++) {
      h.push(live, ev.started(), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
      await settle()
      const row = h.turns().find(t => t.state === 'live')
      if (!row) break
      live = row.turn_id
    }
    expect(h.placed()).toEqual([a.turnId, now.turnId, next1.turnId, next2.turnId, later.turnId])
  }))

  it('stop ends that turn only: the queue carries on', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-stp01'))
    await settle()
    const b = ok(await h.submit('c1', 'key-stp02'))
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    expect(h.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId]])
    h.push(a.turnId, ev.failed('stopped'), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }, true))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
    expect(h.turn(b.turnId).state).toBe('live')
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ refused: { code: 'conflict', reason: 'turn_ended' } })
    expect(h.core.stop(b.turnId, { kind: 'person', memberId: OTHER })).toEqual({ refused: { code: 'not_found' } })
  }))

  it('a file the runner could not save after a stop is named in the chat, and the next turn is told', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-stf01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('making it'))
    h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })
    h.push(a.turnId, ev.checkpoint(2, null, null), { type: 'file_refused', path: 'outputs/report.xlsx', reason: 'save_failed' }, { type: 'file_refused_more', count: 3 },
      ev.failed('stopped'), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
    expect(h.events(a.runId).filter(e => e.type === 'file.refused')).toEqual([expect.objectContaining({ turnId: a.turnId, name: 'report.xlsx', reason: 'save_failed' })])
    expect(lastRefused(h.sql, 'c1', 't_next')).toEqual({ files: [{ name: 'report.xlsx', reason: 'save_failed' }], more: 3 })
  }))

  it('interrupt asks the runner; a success after it is interrupted; now-priority interrupts the live turn', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-int01'))
    await settle()
    expect(h.core.interrupt(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    h.push(a.turnId, ev.started(), ev.text('partial'), ev.finished('error_during_execution'), ev.released(null, true))
    expect(h.turn(a.turnId)).toMatchObject({ outcome: 'interrupted' })
    const b = ok(await h.submit('c2', 'key-int02'))
    await settle()
    ok(await h.submit('c2', 'key-int03', { priority: 'now' }))
    expect(h.pool.calls.filter(c => c.method === 'interrupt').map(c => c.args)).toEqual([['runner-0', a.turnId], ['runner-0', b.turnId]])
  }))
})

describe('a now message sent before the turn it replaces went live', () => {
  /** The first turn held in its start (or its placement), then a `now` message. */
  const replaced = async (h: Harness, at: 'model' | 'place') => {
    const hold = deferred()
    let a: string | null = null
    h.core.beforeStep = async (step, turnId) => { if (step === at && (a ??= turnId) === turnId) await hold.promise }
    a = ok(await h.submit('c1', 'key-nws01')).turnId
    await settle()
    expect(h.turn(a).state).toBe('starting')
    const b = ok(await h.submit('c1', 'key-nws02', { priority: 'now' }))
    return { a, b, release: async () => { hold.resolve(); await settle() } }
  }

  it('a turn still in its start reads ends interrupted and never goes live; the new one starts at once', () => inAgent(async h => {
    const { a, b, release } = await replaced(h, 'model')
    expect(h.turn(a)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
    expect(b.position).toBe('starting')
    await release()
    expect(h.turn(b.turnId).state).toBe('live')
    expect(h.placed()).toEqual([b.turnId])
    expect(h.events(b.runId).filter(e => e.type === 'turn.started').map(e => 'turnId' in e && e.turnId)).toEqual([b.turnId])
    expect(h.events(b.runId).filter(e => e.type === 'turn.finished')).toMatchObject([{ turnId: a, outcome: 'interrupted' }])
  }))

  it('a turn whose placement is on its way is stopped on its runner; the new one starts once it lets go', () => inAgent(async h => {
    const { a, b, release } = await replaced(h, 'place')
    expect(h.turn(a)).toMatchObject({ state: 'ending', fenced: 1, outcome: 'interrupted' })
    await release()
    expect(h.pool.calls.some(c => c.method === 'stop' && c.args[1] === a)).toBe(true)
    h.push(a, ev.started(), ev.failed('stopped'), ev.released(null, false))
    await settle()
    expect(h.turn(b.turnId).state).toBe('live')
    expect(h.events(b.runId).filter(e => e.type === 'turn.started').map(e => 'turnId' in e && e.turnId)).toEqual([b.turnId])
  }))

  it("a fix started from Today is replaced too, while it's still starting", () => inAgent(async h => {
    await d1Chat('c1', MEMBER)
    h.pool.placeAnswer = { queued: true }
    const a = await h.core.submitTurn({
      chatId: 'c1', by: { kind: 'person', memberId: MEMBER }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 25,
      webFetchDomains: null, input: { clientTurnKey: 'key-nwf01', text: 'fix it', priority: 'next', model: 'sonnet', attachments: [] },
    }, { source: 'fix' })
    if ('refused' in a) throw new Error(`refused ${JSON.stringify(a)}`)
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', source: 'fix' })
    h.pool.placeAnswer = { admitted: 'runner-0' }
    const b = ok(await h.submit('c1', 'key-nwf02', { priority: 'now' }))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
    expect(h.turn(b.turnId).state).toBe('live')
  }))

  it('a turn put back in the queue by a runner that would not take it is not asked after the new one', () => inAgent(async h => {
    h.pool.placeAnswer = { refused: 'draining' }
    const a = ok(await h.submit('c1', 'key-nwr01'))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'queued', budget_wait_since_ms: null })
    h.pool.placeAnswer = { admitted: 'runner-0' }
    const b = ok(await h.submit('c1', 'key-nwr02', { priority: 'now' }))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
    expect(h.turn(b.turnId).state).toBe('live')
  }))

  it('a turn waiting in the placement queue leaves it', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-nws03'))
    await settle()
    expect(h.turn(a.turnId).pool_queued).toBe(1)
    h.pool.placeAnswer = { admitted: 'runner-0' }
    const b = ok(await h.submit('c1', 'key-nws04', { priority: 'now' }))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
    expect(h.pool.queue).toEqual([])
    expect(h.turn(b.turnId).state).toBe('live')
  }))

  it('a turn back in the queue for the budget is not asked after the new one; one queued behind it still is', () => inAgent(async h => {
    h.usage.reserveAnswer = { refused: 'budget_busy' }
    const a = ok(await h.submit('c1', 'key-nws05'))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'queued' })
    expect(h.turn(a.turnId).budget_wait_since_ms).not.toBeNull()
    const later = ok(await h.submit('c1', 'key-nws06'))
    await settle()
    h.usage.reserveAnswer = { reservedMicro: 250_000 }
    const b = ok(await h.submit('c1', 'key-nws07', { priority: 'now' }))
    await settle()
    expect(h.turn(b.turnId).state).toBe('live')
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
    h.push(b.turnId, ...fullAnswer('b', 2))
    await settle()
    expect(h.turn(later.turnId).state).toBe('live')
  }))
})

describe('pause with live turns (N2)', () => {
  it('the grace ingests checkpoint and released; no chat ends damaged; resume starts nothing', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ps001'))
    const b = ok(await h.submit('c2', 'key-ps002'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('a'))
    h.push(b.turnId, ev.started(), ev.text('b'))
    const q = ok(await h.submit('c1', 'key-ps003'))
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    expect(h.turn(q.turnId).state).toBe('cancelled')
    expect(h.push(a.turnId, ev.text('dropped'), ev.checkpoint(3, null, null))).toEqual({ ackSeq: 3, stop: true })
    h.push(a.turnId, ev.failed('stopped'), ev.released({ mainEntries: 3, lastUuid: null, lastUuidIndex: null }))
    h.push(b.turnId, ev.released({ mainEntries: 2, lastUuid: 'u', lastUuidIndex: 1 }))
    expect(h.sql.exec('SELECT session FROM chat_state ORDER BY chat_id').toArray().map(r => r.session)).toEqual(['resumable', 'resumable'])
    expect(h.events(a.runId).filter(e => e.type === 'part')).toHaveLength(1)
    expect(await h.core.resume({ kind: 'person', memberId: 'm_admin' })).toEqual({ paused: false, at: null, by: null })
    await h.tick(MIN)
    expect(h.turns().filter(t => t.state === 'starting' || t.state === 'live')).toEqual([])
  }))

  it('a fenced turn whose runner never answers ends at the grace, damaged only if its query ran', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-ps004'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('a'))
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    await h.tick(GRACE_MS)
    expect(h.turn(a.turnId).state).toBe('ended')
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
  }))
})

describe('the watchdog (1.3)', () => {
  it('pushes stop at minute 16: unknown twice 30 s apart → one session_crashed, the chat free', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-wd001'))
    await settle()
    for (let m = 0; m < 16; m++) { await h.tick(MIN); h.push(a.turnId, ev.text(`m${m}`)) }
    h.pool.statusAnswer = { state: 'unknown', containerGone: false }
    await h.tick(PUSH_SILENT_MS)
    expect(h.turn(a.turnId).state).toBe('live')
    await h.tick(30 * SEC)
    expect(h.events(a.runId).filter(e => e.type === 'turn.finished')).toEqual([expect.objectContaining({ outcome: 'failed', reason: 'session_crashed' })])
    await h.tick(GRACE_MS)
    expect(h.turn(a.turnId).state).toBe('ended')
    // The query ran and no checkpoint came: damaged (4.7); the chat isn't blocked: its owner's reset frees it.
    expect(refusal(await h.submit('c1', 'key-wd002'))).toEqual({ code: 'conflict', reason: 'session_damaged' })
    expect(h.core.resetSession('c1', { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    expect(ok(await h.submit('c1', 'key-wd002')).position).toBe('starting')
  }))

  it('a container that dies during a follow-up leaves the task at its last saved answer: the turn failed, the next message carries on from there', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-died1'))
    await settle()
    h.push(a.turnId, ...fullAnswer('one', 2))
    const b = ok(await h.submit('c1', 'key-died2'))
    await settle()
    h.push(b.turnId, ev.started(), ev.text('half'))
    h.pool.runnerTurns.set('runner-0', [b.turnId])
    h.core.containerExited('runner-0', 1, true)
    await h.tick(GRACE_MS)
    expect(h.turn(b.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', recovered: 1 })
    expect(h.sql.exec('SELECT session, checkpoint_main_entries AS m FROM chat_state').one()).toEqual({ session: 'resumable', m: 2 })
    expect(h.events(b.runId).some(e => e.type === 'notice' && e.code === 'session_damaged')).toBe(false)
    const c = ok(await h.submit('c1', 'key-died3'))
    await settle()
    expect(JSON.parse(h.turn(c.turnId).start_json!)).toMatchObject({ resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } })
  }))

  it('the ambiguous path: a stop that rejects goes on to status; two unreachable with the container gone fail it (H3)', () => inAgent(async h => {
    h.pool.placeAnswer = { ambiguous: 'runner-0' }
    h.pool.stop = async (runner, turnId) => { h.pool.calls.push({ method: 'stop', args: [runner, turnId] }); throw new Error('container gone') }
    h.pool.statusAnswer = { state: 'unreachable', containerGone: true }
    const a = ok(await h.submit('c1', 'key-h3st1'))
    await settle()
    await h.tick(0)
    expect(h.turn(a.turnId).state).toBe('starting')
    await h.tick(30 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed' })
    expect(h.pool.calls.filter(c => c.method === 'status')).toHaveLength(2)
    expect(h.sched.quarantinedCount()).toBe(0)
  }))

  it('the ambiguous path: unreachable forever without containerGone fails it at claim + 45 minutes (H3)', () => inAgent(async h => {
    h.pool.placeAnswer = { ambiguous: 'runner-0' }
    h.pool.statusAnswer = { state: 'unreachable', containerGone: false }
    const a = ok(await h.submit('c1', 'key-h3st2'))
    await settle()
    for (let i = 0; i < 89; i++) await h.tick(30 * SEC)
    expect(h.turn(a.turnId).state).toBe('starting')
    await h.tick(30 * SEC)
    await h.tick(30 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed' })
  }))

  it('a single unreachable fails nothing; two with the container gone fail it', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-wd003'))
    await settle()
    h.pool.statusAnswer = { state: 'unreachable', containerGone: false }
    await h.tick(PUSH_SILENT_MS)
    await h.tick(30 * SEC)
    expect(h.turn(a.turnId).state).toBe('live')
    h.pool.statusAnswer = { state: 'unreachable', containerGone: true }
    await h.tick(30 * SEC)
    await h.tick(30 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ending', failure: 'session_crashed' })
  }))

  it('an ending turn the runner no longer knows ends with its stored outcome, not a second failure', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-wd004'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.checkpoint(2, null, null), ev.success())
    h.pool.statusAnswer = { state: 'unknown', containerGone: false }
    await h.tick(90 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done', failure: null })
    expect(h.events(a.runId).filter(e => e.type === 'turn.finished')).toHaveLength(1)
  }))

  it('12 minutes without progress (heartbeats only) fences with timeout', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-wd005'))
    await settle()
    h.push(a.turnId, ev.started())
    for (let s = 0; s < INACTIVITY_MS; s += 30 * SEC) { await h.tick(30 * SEC); h.push(a.turnId, ev.heartbeat()) }
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ending', failure: 'timeout' })
  }))
})

describe('resets (N3)', () => {
  it('a reset during reserve: after seeds the turn starts once and the chat is free', () => inAgent(async h => {
    h.core.beforeStep = async step => { if (step === 'reserve') await new Promise(() => {}) }
    const a = ok(await h.submit('c1', 'key-rs001'))
    await settle()
    const h2 = h.restart()
    await h2.tick(0)
    await settle()
    expect(h2.placed()).toEqual([a.turnId])
    expect(h2.turn(a.turnId).state).toBe('live')
  }))

  it('a reset between ended and the next start: the queued turn starts once', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rs002'))
    await settle()
    const b = ok(await h.submit('c1', 'key-rs003'))
    h.core.beforeStep = async step => { if (step === 'reserve') await new Promise(() => {}) }
    h.push(a.turnId, ...fullAnswer('a', 2))
    expect(h.turn(b.turnId).state).toBe('starting')
    const h2 = h.restart()
    await h2.tick(0)
    await settle()
    expect(h2.placed()).toEqual([a.turnId, b.turnId])
    expect(h2.turn(b.turnId).state).toBe('live')
  }))

  it('a reset after the claim with a placement made: the ambiguous path, never another runner', () => inAgent(async h => {
    h.pool.placeAnswer = () => new Promise(() => {})
    const a = ok(await h.submit('c1', 'key-rs004'))
    await settle()
    h.sql.exec("UPDATE turns SET runner = 'runner-0' WHERE turn_id = ?", a.turnId)   // the real pool writes it before its await
    const h2 = h.restart()
    h2.pool.statusAnswer = { state: 'unknown', containerGone: false }
    h2.pool.placeAnswer = { admitted: 'runner-1' }
    await h2.tick(0)
    expect(h2.pool.calls.filter(c => c.method === 'stop').map(c => c.args)).toEqual([['runner-0', a.turnId]])
    await h2.tick(30 * SEC)
    await settle()
    expect(h2.turn(a.turnId)).toMatchObject({ state: 'live', runner: 'runner-1' })
  }))

  it('a turn waiting in the placement queue keeps its place across a reset, and starts once a runner takes it', () => inAgent(async h0 => {
    h0.pool.placeAnswer = { queued: true }
    const a = ok(await h0.submit('c1', 'key-rstq1'))
    await settle()
    expect(h0.turn(a.turnId)).toMatchObject({ state: 'starting', pool_queued: 1 })
    const h = h0.restart()
    await h.tick(0)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', pool_queued: 1 })
    expect(h.events(a.runId).some(e => e.type === 'turn.cancelled')).toBe(false)
    h.pool.placeAnswer = { admitted: 'runner-0' }
    await h.core.retryPlacement(a.turnId)
    expect(h.turn(a.turnId).state).toBe('live')
  }))

  it('a drain with a queued follow-up: nothing starts during it; after warm-up the follow-up starts', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-dr001'))
    await settle()
    const b = ok(await h.submit('c1', 'key-dr002'))
    h.core.drain()
    h.push(a.turnId, ...fullAnswer('a', 2))
    expect(h.turn(b.turnId).state).toBe('queued')
    expect(h.dueTasks().map(t => t.id)).toContain(`run-advance:${a.runId}`)
    await h.core.warmup()
    await h.tick(0)
    await settle()
    expect(h.placed()).toEqual([a.turnId, b.turnId])
  }))
})

describe('budget_busy (4.4 step 2)', () => {
  it('back to queued, retried 15 s later, failed after 2 minutes of waiting', () => inAgent(async h => {
    h.usage.reserveAnswer = { refused: 'budget_busy' }
    const a = ok(await h.submit('c1', 'key-bud01'))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'queued' })
    expect(h.events(a.runId).filter(e => e.type === 'notice')).toEqual([expect.objectContaining({ code: 'budget_busy' })])
    await h.tick(14 * SEC)
    expect(h.usage.calls.filter(c => c.method === 'reserve')).toHaveLength(1)
    await h.tick(SEC)
    expect(h.usage.calls.filter(c => c.method === 'reserve')).toHaveLength(2)
    for (let i = 0; i < 8; i++) await h.tick(15 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'budget_busy' })
  }))

  it('cap_reached cancels the turn with a notice', () => inAgent(async h => {
    h.usage.reserveAnswer = { refused: 'cap_reached' }
    const a = ok(await h.submit('c1', 'key-bud02'))
    await settle()
    expect(typesOf(h.events(a.runId))).toEqual(['run.started', 'turn.queued', 'notice', 'turn.cancelled', 'run.finished'])
  }))

  it('no_limit cancels the turn with its own notice and reason', () => inAgent(async h => {
    h.usage.reserveAnswer = { refused: 'no_limit' }
    const a = ok(await h.submit('c1', 'key-bud03'))
    await settle()
    expect(h.events(a.runId).filter(e => e.type === 'notice' || e.type === 'turn.cancelled'))
      .toEqual([expect.objectContaining({ type: 'notice', code: 'no_limit' }), expect.objectContaining({ type: 'turn.cancelled', why: 'no_limit' })])
  }))
})

describe('the start hold goes back (H2 of #153: call-lease)', () => {
  const releases = (h: Parameters<Parameters<typeof inAgent>[0]>[0]) => h.usage.calls.filter(c => c.method === 'release').map(c => c.args[0])

  // PR 2b: the hold goes back through the turn's ledger queue at the end itself (no task wait), once.
  it('after a full answer: one release at the end, none after', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-h2a01'))
    await settle()
    expect(releases(h)).toEqual([])
    h.push(a.turnId, ...fullAnswer('a', 2))
    await settle()
    expect(releases(h)).toEqual([a.turnId])
    await h.tick(0)
    expect(releases(h)).toEqual([a.turnId])
  }))

  it('after a reserve and a pool_full expiry', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-h2a02'))
    await settle()
    h.core.placementExpired(a.turnId)
    await h.tick(0)
    expect(releases(h)).toEqual([a.turnId])
  }))

  it('after a pause of a turn in the placement queue', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const a = ok(await h.submit('c1', 'key-h2a03'))
    await settle()
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    await h.tick(0)
    expect(releases(h)).toEqual([a.turnId])
  }))

  it('a second settle of the same turn sends nothing', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-h2a04'))
    await settle()
    h.push(a.turnId, ...fullAnswer('a', 2))
    await h.tick(0)
    expect(await h.core.leaseTask(a.turnId)).toEqual({ done: true })
    expect(releases(h)).toEqual([a.turnId])
  }))

  // PR 2b: only storage being down is retried (`StoreUnavailableError`, what W4's ledger throws for a D1 failure); any
  // other error is the ledger refusing for good and is dropped (gate.test.ts, #154's review).
  it('a release that fails is retried until answered', () => inAgent(async h => {
    let fail = true
    const real = h.usage.release.bind(h.usage)
    h.usage.release = async (t, n) => { if (fail) { fail = false; h.usage.calls.push({ method: 'release', args: [t, n] }); throw new StoreUnavailableError('usage ledger', new Error('D1 down')) } return real(t, n) }
    const a = ok(await h.submit('c1', 'key-h2a05'))
    await settle()
    h.push(a.turnId, ...fullAnswer('a', 2))
    // The failed release is answered (with its retry time) before the clock moves.
    await settle()
    await h.tick(0)
    expect(releases(h)).toEqual([a.turnId])
    await h.tick(30 * SEC)
    expect(releases(h)).toEqual([a.turnId, a.turnId])
    expect(h.turn(a.turnId).settled).toBe(1)
  }))
})

describe('round 1 lows (#153: L2, L4, L5)', () => {
  const me = { kind: 'person' as const, memberId: MEMBER }

  it('L4: a failed interrupt send is asked again on the next click', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-l4i01'))
    await settle()
    let fail = true
    h.pool.interrupt = async (r, t) => { h.pool.calls.push({ method: 'interrupt', args: [r, t] }); if (fail) { fail = false; throw new Error('down') } }
    h.core.interrupt(a.turnId, me)
    await settle()
    expect(h.turn(a.turnId).interrupt_asked).toBe(0)
    h.core.interrupt(a.turnId, me)
    await settle()
    expect(h.pool.calls.filter(c => c.method === 'interrupt')).toHaveLength(2)
    expect(h.turn(a.turnId).interrupt_asked).toBe(1)
  }))

  it("L5: a file confirm's retry during a drain re-arms the run's advance at the drain's expiry", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-l5d01'))
    await settle()
    const b = ok(await h.submit('c1', 'key-l5d02'))
    h.core.drain()
    const until = h.pool.drainAnswer.drainingUntilMs!
    let fail = true
    h.files.confirm = async () => { if (fail) { fail = false; throw new Error('D1 down') } return null }
    h.push(a.turnId, ev.started(), ev.fileSaved('outputs/x.csv', 'c'.repeat(64)), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
    await settle()
    await h.tick(30 * SEC)
    expect(h.turn(b.turnId).state).toBe('queued')
    expect(h.dueTasks().find(t => t.id === `run-advance:${a.runId}`)?.due_at_ms).toBe(until)
  }))

  it('M01: a retried key from another member is not found, never the original answer', () => inAgent(async h => {
    ok(await h.submit('c1', 'key-m0101'))
    expect(await h.submit('c1', 'key-m0101', { member: OTHER })).toEqual({ refused: { code: 'not_found' } })
  }))

  it('M03: 20 queued per member, 200 per brand', () => inAgent(async h => {
    h.pool.placeAnswer = () => new Promise(() => {})
    for (let c = 0; c < 3; c++) ok(await h.submit(`m3-${c}`, `key-m03s${c}`))
    for (let i = 0; i < 20; i++) ok(await h.submit(`m3-${i % 3}`, `key-m03q${String(i).padStart(3, '0')}`))
    expect(await h.submit('m3-0', 'key-m03over')).toEqual({ refused: { code: 'rate_limited', reason: 'queue_full' } })
    // The brand bound, with queued rows written for 200 other members' turns.
    for (let i = 0; i < 200; i++) {
      h.sql.exec(`INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text,
        attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, created_at_ms)
        VALUES (?, 'r_x', ?, ?, 0, 'k', 'h', 'queued', 'next', 'q', '[]', 'm', 'p', 's', 'low', 25, 'queued', 0)`, `t_b${i}`, `cb${i}`, `m_b${i}`)
    }
    expect(await h.submit('fresh', 'key-m03brand', { member: 'm_fresh' })).toEqual({ refused: { code: 'rate_limited', reason: 'queue_full' } })
  }))

  it('M09: no checkpoint but the query never ran: a fenced turn ends at the grace with the session not damaged', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-m0901'))
    await settle()
    h.push(a.turnId, ev.started())
    void h.core.pause({ kind: 'person', memberId: 'm_admin' })
    await h.tick(GRACE_MS)
    expect(h.turn(a.turnId).state).toBe('ended')
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('none')
  }))

  it('M15: a mirror_error wins over a later checkpoint', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-m1501'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.mirrorError(), ev.checkpoint(3, 'u', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u', lastUuidIndex: 2 }))
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
  }))

  it('M20: route 49 refuses a chat with a live or queued turn and changes nothing', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-m2001'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.mirrorError())
    expect(h.core.resetSession('c1', me)).toEqual({ refused: { code: 'conflict' } })
    expect(h.sql.exec('SELECT session FROM chat_state').one().session).toBe('damaged')
    expect(h.core.resetSession('c1', { kind: 'person', memberId: OTHER })).toEqual({ refused: { code: 'not_found' } })
  }))

  it('M27: an ending turn with two unreachable answers ends only once the container is gone', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-m2701'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('x'), ev.checkpoint(2, null, null), ev.success())
    h.pool.statusAnswer = { state: 'unreachable', containerGone: false }
    await h.tick(90 * SEC); await h.tick(30 * SEC); await h.tick(30 * SEC)
    expect(h.turn(a.turnId).state).toBe('ending')
    h.pool.statusAnswer = { state: 'unreachable', containerGone: true }
    await h.tick(30 * SEC); await h.tick(30 * SEC)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done' })
  }))

  it('M29: interrupting a queued turn records interrupted, not stopped', () => inAgent(async h => {
    ok(await h.submit('c1', 'key-m2901'))
    await settle()
    const q = ok(await h.submit('c1', 'key-m2902'))
    h.core.interrupt(q.turnId, me)
    expect(h.turn(q.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
  }))

  it('M30: a chat on another provider refuses provider_changed', () => inAgent(async h => {
    ok(await h.submit('c1', 'key-m3001'))
    h.sql.exec("UPDATE chat_state SET provider = 'other' WHERE chat_id = 'c1'")
    expect(await h.submit('c1', 'key-m3002')).toEqual({ refused: { code: 'conflict', reason: 'provider_changed' } })
  }))

  it('MAX_REQUEUES: a third requeue fails the turn session_crashed', () => inAgent(async h => {
    h.pool.placeAnswer = { ambiguous: 'runner-0' }
    h.pool.statusAnswer = { state: 'unknown', containerGone: false }
    const a = ok(await h.submit('c1', 'key-mrq01'))
    await settle()
    for (let i = 0; i < 12; i++) { await h.tick(30 * SEC); await settle() }
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', requeues: 2 })
  }))

  it('released while live with no terminal event fails protocol', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rel01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.released(null, false))
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'protocol' })
  }))

  it('onMemberRemoved fences a live turn and revokes its token', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rem02'))
    await settle()
    const hash = hashOf(h, a.turnId)
    h.core.onMemberRemoved(MEMBER)
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ending', fenced: 1, cancel_why: 'removed' })
    expect(h.core.checkRunToken(hash, 'events')).toEqual({ refused: 'revoked' })
  }))

  it('placement answers files and draining: failed files; back to the queue', () => inAgent(async h => {
    h.pool.placeAnswer = { refused: 'files' }
    const a = ok(await h.submit('c1', 'key-pla01'))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', failure: 'files' })
    h.pool.placeAnswer = { refused: 'draining' }
    const b = ok(await h.submit('c2', 'key-pla02'))
    await settle()
    expect(h.turn(b.turnId)).toMatchObject({ state: 'queued', requeues: 0 })
  }))
})

describe('tokens, count_tokens and the audit row', () => {
  it('a live turn has an open token; at ended every route is closed; long-expired rows are pruned (obligation 4)', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-tok01'))
    await settle()
    const hash = hashOf(h, a.turnId)
    expect(h.core.checkRunToken(hash, 'model')).toMatchObject({ turnId: a.turnId, chatId: 'c1', memberId: MEMBER })
    h.push(a.turnId, ev.started(), ev.success())
    expect(h.core.checkRunToken(hash, 'model')).toEqual({ refused: 'closed' })
    expect(h.core.checkRunToken(hash, 'events')).toMatchObject({ turnId: a.turnId })
    h.push(a.turnId, ev.released(null, false))
    expect(h.core.checkRunToken(hash, 'events')).toEqual({ refused: 'closed' })
    h.clock.now += 45 * MIN + 24 * 60 * MIN + 1
    const b = ok(await h.submit('c2', 'key-tok02'))
    await settle()
    h.push(b.turnId, ev.started(), ev.success(), ev.released(null, false))
    expect(h.core.checkRunToken(hash, 'events')).toEqual({ refused: 'unknown' })
  }))

  it('with AUDIT_BACKGROUND the audit route closes at released, not at the terminal event or a fence; off it closes with model', () => {
    for (const on of [true, false]) {
      const { first, last } = turnRoutes(on)
      expect([...first, ...last].sort()).toEqual([...EGRESS_ROUTES].sort())
      expect(last.includes('audit')).toBe(on)
    }
  })

  // Off, the route closes with model at the terminal event or a fence (the other test above), and the start says nothing.
  it('a turn that ends with audit entries the runner took and never got stored logs how many; with all stored, nothing', () => inAgent(async h => {
    const entry = (toolUseId: string) => ({ hook: 'PreToolUse', toolName: 'Bash', toolUseId, decision: 'allow', input: { cut: false, value: {} } }) as const
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const gaps = () => errors.mock.calls.map(c => c[0] as { event?: string }).filter(c => c.event === 'audit_records_missing')
    try {
      const run = async (key: string, chat: string, stored: string[]) => {
        const a = ok(await h.submit(chat, key))
        await settle()
        h.push(a.turnId, ev.started(), ...['tu_1', 'tu_2', 'tu_3'].map(id => ({ type: 'audit' as const, entry: entry(id) })))
        for (const [n, id] of stored.entries()) await h.core.writeToolCall(a.turnId, n, entry(id))
        h.push(a.turnId, ev.checkpoint(1, 'u1', 0), ev.success(), ev.released({ mainEntries: 1, lastUuid: 'u1', lastUuidIndex: 0 }))
        await settle()
        expect(h.turn(a.turnId).state).toBe('ended')
        return a.turnId
      }
      await run('key-gap-none', 'c-gap-none', ['tu_1', 'tu_2', 'tu_3'])
      expect(gaps()).toEqual([])
      const lost = await run('key-gap-lost', 'c-gap-lost', ['tu_2'])
      expect(gaps()).toEqual([{ event: 'audit_records_missing', turnId: lost, taken: 3, missing: 2 }])
    } finally {
      errors.mockRestore()
    }
  }))

  it.runIf(SPEED_SWITCHES.AUDIT_BACKGROUND)('a turn that ended or was fenced still stores its late audit records until released', () => inAgent(async h => {
    const entry = { hook: 'PreToolUse', toolName: 'Bash', toolUseId: 'tu_late', decision: 'allow', input: { cut: false, value: {} } } as const
    const stored = async (turnId: string) => (await env.DB.prepare('SELECT n, tool FROM tool_calls WHERE turn_id = ?').bind(turnId).all()).results
    const a = ok(await h.submit('c1', 'key-aud01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.success())
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'model')).toEqual({ refused: 'closed' })
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'audit')).toMatchObject({ turnId: a.turnId })
    await h.core.writeToolCall(a.turnId, 0, entry)
    expect(await stored(a.turnId)).toEqual([{ n: 0, tool: 'Bash' }])
    h.push(a.turnId, ev.released(null, false))
    expect(h.core.checkRunToken(hashOf(h, a.turnId), 'audit')).toEqual({ refused: 'closed' })

    const b = ok(await h.submit('c2', 'key-aud02'))
    await settle()
    h.push(b.turnId, ev.started())
    expect(h.core.stop(b.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    expect(h.turn(b.turnId)).toMatchObject({ state: 'ending', fenced: 1 })
    expect(h.core.checkRunToken(hashOf(h, b.turnId), 'mcp')).toEqual({ refused: 'closed' })
    expect(h.core.checkRunToken(hashOf(h, b.turnId), 'audit')).toMatchObject({ turnId: b.turnId })
    await h.core.writeToolCall(b.turnId, 0, entry)
    expect(await stored(b.turnId)).toEqual([{ n: 0, tool: 'Bash' }])
  }))

  it("a person's turn's start says auditLate exactly when its audit route stays open until released", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-late1'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    expect(RunStart.safeParse(start).success).toBe(true)
    expect('auditLate' in start).toBe(LAST_ROUTES.includes('audit'))
    if (LAST_ROUTES.includes('audit')) expect(start.auditLate).toBe(true)
  }))

  it("a turn's start says storeDelta exactly when the STORE_DELTA_CHECK switch is on", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-dlta1'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    expect(RunStart.safeParse(start).success).toBe(true)
    expect('storeDelta' in start).toBe(SPEED_SWITCHES.STORE_DELTA_CHECK)
  }))

  it('count_tokens counts on the turn row, 50 at most', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-cnt01'))
    const answers = Array.from({ length: 51 }, () => h.core.noteCountTokens(a.turnId))
    expect(answers.filter(Boolean)).toHaveLength(50)
    expect(answers[50]).toBe(false)
  }))

  it('writeToolCall writes the redacted row once', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-aud01'))
    const entry = { hook: 'PreToolUse', toolName: 'WebFetch', toolUseId: 'tu_1', decision: 'allow', input: { url: 'https://example.test/' } }
    await h.core.writeToolCall(a.turnId, 0, entry)
    await h.core.writeToolCall(a.turnId, 0, { ...entry, decision: 'deny' })
    const rows = (await env.DB.prepare('SELECT * FROM tool_calls WHERE turn_id = ?').bind(a.turnId).all()).results
    // sha256('{"url":"https://example.test/"}'), computed outside this code.
    expect(rows).toEqual([expect.objectContaining({ n: 0, chat_id: 'c1', member_id: MEMBER, hook: 'PreToolUse', tool: 'WebFetch', decision: 'allow', input_bytes: 31, input_sha256: 'adcda36e7e491755172fab765e4ce4c026677ceec109930865bdfbae9f733614' })])
    expect(JSON.stringify(rows)).not.toContain('example.test')
  }))
})

describe('a platform stop before anything ran: one re-run (A9)', () => {
  const ends = (h: Harness, runId: string, turnId: string) =>
    h.events(runId).filter(e => (e.type === 'turn.finished' || e.type === 'turn.cancelled') && e.turnId === turnId)

  for (const reason of ['stopped', 'session_crashed'] as const) {
    it(`an un-asked failed ${reason}, then released with nothing run: no turn.finished, placed again, the re-run ends done`, () => inAgent(async h => {
      const a = ok(await h.submit('c1', `key-rr-${reason.slice(0, 4)}`))
      await settle()
      h.push(a.turnId, ev.started(), ev.failed(reason))
      expect(ends(h, a.runId, a.turnId)).toEqual([])
      expect(h.turn(a.turnId)).toMatchObject({ state: 'ending', outcome: null })
      h.nextRunner.name = 'runner-1'
      h.pool.placeAnswer = { admitted: 'runner-1' }
      h.push(a.turnId, ev.released(null, false))
      await settle()
      expect(ends(h, a.runId, a.turnId)).toEqual([])
      expect(h.placed()).toEqual([a.turnId, a.turnId])
      expect(h.turn(a.turnId)).toMatchObject({ state: 'live', runner: 'runner-1', requeues: 1, runner_last_seq: -1 })
      h.push(a.turnId, ...fullAnswer('the answer', 2))
      await settle()
      expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'done' })])
      expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done', requeues: 1 })
      expect(typesOf(h.events(a.runId))).toEqual(['run.started', 'turn.queued', 'turn.started', 'turn.started', 'part', 'turn.finished', 'run.finished'])
    }))
  }

  // The runner's end when the run's MCP servers didn't connect: no prompt went in, its empty store checkpointed first.
  it('a session that could not start its turn (an empty checkpoint, failed session_crashed, released with no query): placed again, the re-run ends done', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-tools'))
    await settle()
    h.push(a.turnId, ev.started(), ev.checkpoint(0), ev.failed('session_crashed'), ev.released({ mainEntries: 0, lastUuid: null, lastUuidIndex: null }, false))
    await settle()
    expect(ends(h, a.runId, a.turnId)).toEqual([])
    expect(h.placed()).toEqual([a.turnId, a.turnId])
    h.push(a.turnId, ...fullAnswer('the answer', 2))
    await settle()
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'done' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'done', requeues: 1 })
  }))

  // The same end on a resume: the SDK loaded its transcript before the check, so the root says the query ran. No re-run;
  // the turn is a try-again and the chat stays resumable at the checkpoint it had (nothing was written).
  it('a resume that could not start its turn (its loaded checkpoint, failed session_crashed, released with the query run): a try-again, the chat still resumable', () => inAgent(async h => {
    const first = ok(await h.submit('c1', 'key-rr-res01'))
    await settle()
    h.push(first.turnId, ...fullAnswer('first', 2))
    await settle()
    const a = ok(await h.submit('c1', 'key-rr-res02'))
    await settle()
    h.push(a.turnId, ev.started(), ev.checkpoint(2, 'u2', 1), ev.failed('session_crashed'), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }, true))
    await settle()
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', requeues: 0 })
    expect(h.placed()).toEqual([first.turnId, a.turnId])
    expect(h.sql.exec('SELECT session, checkpoint_main_entries AS m FROM chat_state').one()).toMatchObject({ session: 'resumable', m: 2 })
  }))

  it('a second platform stop on the re-run ends it failed session_crashed (a try-again), with no second re-run', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-twice'))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('stopped'), ev.released(null, false))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('stopped'), ev.released(null, false))
    await settle()
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', requeues: 1 })
    expect(h.placed()).toEqual([a.turnId, a.turnId])
  }))

  it('released with queryRan true ends it as today (no re-run), shown as failed session_crashed', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-ran01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('session_crashed'), ev.released(null, true))
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', requeues: 0 })
    // Something already shown: ended at once, and a stop nobody pressed shows as a try-again, never as `stopped`.
    const b = ok(await h.submit('c2', 'key-rr-ran02'))
    await settle()
    h.push(b.turnId, ev.started(), ev.text('half an answer'), ev.failed('stopped'))
    expect(ends(h, b.runId, b.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    h.push(b.turnId, ev.released(null, false))
    expect(h.turn(b.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', requeues: 0 })
    expect(h.placed()).toEqual([a.turnId, b.turnId])
  }))

  it("a person's stop is never re-run: before the runner's stop, and while a platform stop is held", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-stp01'))
    await settle()
    expect(h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    h.push(a.turnId, ev.started(), ev.failed('stopped'), ev.released(null, false))
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped', requeues: 0 })
    const b = ok(await h.submit('c2', 'key-rr-stp02'))
    await settle()
    h.push(b.turnId, ev.started(), ev.failed('stopped'))
    expect(h.core.stop(b.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    h.push(b.turnId, ev.released(null, false))
    expect(ends(h, b.runId, b.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'stopped' })])
    expect(h.turn(b.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped', requeues: 0 })
    // An interrupt while held ends it `interrupted`; a delete ends it `deleted`. Neither is re-run.
    const c = ok(await h.submit('c3', 'key-rr-int03'))
    await settle()
    h.push(c.turnId, ev.started(), ev.failed('session_crashed'))
    expect(h.core.interrupt(c.turnId, { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    h.push(c.turnId, ev.released(null, false))
    expect(h.turn(c.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted', requeues: 0 })
    const d = ok(await h.submit('c4', 'key-rr-del04'))
    await settle()
    h.push(d.turnId, ev.started(), ev.failed('stopped'))
    h.core.endChats([{ id: 'c4', rev: 2 }])
    h.push(d.turnId, ev.released(null, false))
    expect(ends(h, d.runId, d.turnId)).toEqual([expect.objectContaining({ type: 'turn.cancelled', why: 'deleted' })])
    expect(h.turn(d.turnId)).toMatchObject({ state: 'ended', requeues: 0 })
    expect(h.placed()).toEqual([a.turnId, b.turnId, c.turnId, d.turnId])
  }))

  it('a held end whose released never comes resolves through the watchdog with its own outcome', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-nore1'))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('stopped'))
    h.pool.statusAnswer = { state: 'unknown', containerGone: false }
    await h.tick(RELEASE_WAIT_MS)
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'session_crashed', requeues: 0 })
    expect(h.placed()).toEqual([a.turnId])
  }))

  it('the re-run books the hold once: the same reservation answers both attempts, one settle', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-cost1'))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('stopped'), ev.released(null, false))
    await settle()
    h.push(a.turnId, ...fullAnswer('the answer', 2))
    await settle()
    await h.tick(0)
    const methods = h.usage.calls.map(c => c.method)
    expect(methods.filter(m => m === 'reserve')).toHaveLength(2)
    expect(methods.filter(m => m === 'settle' || m === 'release')).toHaveLength(1)
    expect(h.usage.final.has(a.turnId)).toBe(true)
    expect(h.usage.monthReserved).toBe(0)
    expect(h.turn(a.turnId)).toMatchObject({ settled: 1, start_hold_micro: 250_000 })
  }))

  it('a model call that reached the gate is never re-run, whatever the runner says of queryRan', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-call1'))
    await settle()
    h.push(a.turnId, ev.started())
    expect(await h.core.admitModelCall(a.turnId, 'call-1', { model: 'claude-sonnet-5-6', inputTokens: 1000, maxTokens: 1000, modifiers: {}, micro: 1 })).toEqual({ granted: true })
    h.push(a.turnId, ev.failed('stopped'), ev.released(null, false))
    await settle()
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', requeues: 0 })
    expect(h.placed()).toEqual([a.turnId])
  }))

  it('a now send during the hold ends the held turn interrupted: the old question is not re-run after the new answer', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-rr-now01'))
    await settle()
    h.push(a.turnId, ev.started(), ev.failed('stopped'))
    const b = ok(await h.submit('c1', 'key-rr-now02', { priority: 'now' }))
    expect(ends(h, a.runId, a.turnId)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'interrupted' })])
    h.push(a.turnId, ev.released(null, false))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted', requeues: 0 })
    expect(h.turn(b.turnId).state).toBe('live')
    h.push(b.turnId, ...fullAnswer('the new answer', 2))
    await settle()
    expect(h.placed()).toEqual([a.turnId, b.turnId])
  }))

  // A restart re-runs `ensureSeeds`, which re-arms the object's maintenance tasks (backup, retention, the sweeps) that the
  // harness cleared at its start. On the next tick they run real D1 work (about 6 s of CPU for one 10-minute tick, which
  // took this whole property past its 25 s limit on a loaded runner), and nothing here observes them. A restart in this
  // property keeps what the object had before it plus the turn's own watchers, as the un-restarted harness has.
  const OWN_TASK = /^(turn-watch|run-advance|call-lease):/
  const restartKeepingTasks = (h: Harness): Harness => {
    const had = new Set(h.dueTasks().map(t => t.id))
    const n = h.restart()
    for (const t of n.dueTasks()) if (!had.has(t.id) && !OWN_TASK.test(t.id)) n.sql.exec('DELETE FROM due_tasks WHERE id = ?', t.id)
    return n
  }
  type Op = 'failedStopped' | 'failedCrashed' | 'released' | 'releasedRan' | 'stop' | 'exited' | 'text' | 'interrupt' | 'pause' | 'deleted' | 'restart'
  const opArb = fc.constantFrom<Op>('failedStopped', 'failedCrashed', 'released', 'releasedRan', 'stop', 'exited', 'text', 'interrupt', 'pause', 'deleted', 'restart')
  // 80 runs take about 5 s on a laptop (seed -2048481261: 4.9 s) and timed out at 25 s once on a loaded runner
  // (run 47484725582, a 1,130 s unit step). Time-boxed at 15 s with a floor of 25 runs: a runner 8 times slower still
  // passes, and one that slows to a crawl fails under the floor, with no raised timeout.
  const A9 = "any order of failed, released, a person's stop, interrupt, pause, delete, containerExited and a reset: every turn ends once and is re-run at most once"
  it(A9, () => checkTimeBoxed(A9, fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), ops => inAgent(async h0 => {
      let h = h0
      const finals: string[] = []
      const watchFinals = () => { h.core.onFinal = t => { finals.push(t.turn_id) } }
      watchFinals()
      const a = ok(await h.submit('c1', 'key-rr-prop1'))
      await settle()
      let gen = 0
      let rev = 1
      // The requeue count when the current attempt's query ran (a text or a releasedRan landed on it): it never moves.
      let ranAt: number | null = null
      for (const o of ops) {
        const t = h.turn(a.turnId)
        const onRunner = t.state === 'live' || t.state === 'ending'
        if (o === 'stop') h.core.stop(a.turnId, { kind: 'person', memberId: MEMBER })
        else if (o === 'interrupt') h.core.interrupt(a.turnId, { kind: 'person', memberId: MEMBER })
        else if (o === 'pause') void h.core.pause({ kind: 'person', memberId: 'm_admin' })
        else if (o === 'deleted') h.core.endChats([{ id: 'c1', rev: ++rev }])
        else if (o === 'restart') { h = restartKeepingTasks(h); watchFinals() }
        else if (o === 'exited') {
          const runner = t.runner ?? 'runner-0'
          h.pool.runnerTurns.set(runner, [a.turnId])
          h.core.containerExited(runner, ++gen, true)
        } else if (onRunner) {
          if (o === 'failedStopped') h.push(a.turnId, ev.failed('stopped'))
          else if (o === 'failedCrashed') h.push(a.turnId, ev.failed('session_crashed'))
          else if (o === 'released') h.push(a.turnId, ev.released(null, false))
          else if (o === 'releasedRan') h.push(a.turnId, ev.released(null, true))
          else h.push(a.turnId, ev.text('x'))
          if ((o === 'text' || o === 'releasedRan') && ranAt === null) ranAt = t.requeues
        }
        await settle()
        expect(ends(h, a.runId, a.turnId).length).toBeLessThanOrEqual(1)
        expect(h.turn(a.turnId).requeues).toBeLessThanOrEqual(1)
        if (ranAt !== null) expect(h.turn(a.turnId).requeues).toBe(ranAt)
      }
      // Then the runner answers whatever is left and the clock runs out every wait: the turn always ends.
      for (let i = 0; i < 6 && !['ended', 'cancelled'].includes(h.turn(a.turnId).state); i++) {
        const t = h.turn(a.turnId)
        if (t.state === 'live') h.push(a.turnId, ev.success(), ev.released(null, true))
        else if (t.state === 'ending') h.push(a.turnId, ev.released(null, true))
        await settle()
        await h.tick(10 * MIN)
      }
      expect(['ended', 'cancelled']).toContain(h.turn(a.turnId).state)
      expect(ends(h, a.runId, a.turnId)).toHaveLength(1)
      expect(finals).toEqual([a.turnId])
      expect(h.turn(a.turnId).requeues).toBeLessThanOrEqual(1)
    })), { numRuns: 80, floor: 25, budgetMs: 15_000 }))
})

describe('S-26: the answer check\'s mark reaches the text part (PR #921 round 1)', () => {
  it('a text the egress marked becomes a checked part; an unmarked one (stored before the check) doesn\'t', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-mark01'))
    await settle()
    const marked = { type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [{ type: 'text', text: 'Checked.', inhouse_links_checked: true }] } }, runId: a.turnId, seq: 1 }
    h.core.ingest(a.turnId, [{ ...ev.started(), runId: a.turnId, seq: 0 }, marked, { ...ev.text('Plain.'), runId: a.turnId, seq: 2 }] as never)
    const parts = h.events(a.runId).flatMap(e => (e.type === 'part' ? [(e as { part: unknown }).part] : []))
    expect(parts).toEqual([{ type: 'text', text: 'Checked.', linksChecked: true }, { type: 'text', text: 'Plain.' }])
  }))
})
