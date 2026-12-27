// The audit transport, root side, against real session processes (fixtures). Ways it could fail, written first:
// - an entry is acked before the egress's /audit/ answered 204, or acked when it failed (5xx, 401, a network error);
//   an entry that isn't posted with its run, n and the run's token;
// - two entries' acks cross, or one goes unanswered and the session's hook waits forever;
// - an entry over the cap, or one that fails the schema, reaches the stream (or crashes the root);
// - a session sends audit as a plain event, skipping the ack;
// - an entry sent after the run ended goes unanswered, so the hook waits out its timeout while the root's grace runs;
// - an entry read after the session stopped waiting for it (it sat in the pipe) is written as if its call ran;
// - the root's wall clock steps (NTP, set by hand) and an expired entry is acked, or a fresh one nacked.
// The helper keys and the title and preview events, also written first:
// - at an accepted version a helper key is lost on the AuditPost or the audit event, or a title or preview isn't passed on.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../../../shared/protocol/index.ts'
import { ends, openRun, postRun, runStart, startTestRoot, waitFor, type TestRoot } from './support/root-client.ts'
import { gate, spawnFixture } from './support/test-seams.ts'

let root: TestRoot
beforeEach(async () => {
  root = await startTestRoot(spawnFixture('fake-session.ts'))
})
afterEach(async () => {
  await root.close()
})

describe('audit entries', () => {
  it('each entry is on the stream, in order, before its ack; every ack names its own id', async () => {
    const events = await postRun(root, runStart({ prompt: 'audit:5' }))
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i))
    const audits = events.filter((e) => e.type === 'audit')
    expect(audits.map((e) => e.type === 'audit' && e.entry.toolUseId)).toEqual(['toolu_0', 'toolu_1', 'toolu_2', 'toolu_3', 'toolu_4'])
    const report = events.find((e) => e.type === 'sdk' && e.message.type === 'audits')
    // The session sent each entry only after the previous one's ack: the report comes after all five entries.
    expect(report!.seq).toBeGreaterThan(audits.at(-1)!.seq)
    expect(report!.type === 'sdk' && report!.message.replies).toEqual([0, 1, 2, 3, 4].map((id) => ({ type: 'audit_ack', id })))
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })

  it('each entry is posted to the egress with its run, n from 0 and the run token, before its ack', async () => {
    const start = runStart({ prompt: 'audit:3' })
    await postRun(root, start)
    expect(root.egress.audits.map((a) => [a.turnId, a.n, a.entry.toolUseId])).toEqual([
      [start.runId, 0, 'toolu_0'],
      [start.runId, 1, 'toolu_1'],
      [start.runId, 2, 'toolu_2'],
    ])
    expect(root.egress.tokens.filter((t) => t.route === 'audit').map((t) => t.token)).toEqual([start.runToken, start.runToken, start.runToken])
    expect(root.egress.tokens.every((t) => t.token === start.runToken)).toBe(true)
  })

  it("the hook isn't acked before the egress's 204", async () => {
    const start = runStart({ prompt: 'audit:1' })
    const held = gate()
    let posted = false
    root.egress.onAudit = async () => {
      posted = true
      await held.promise
      return null
    }
    const run = openRun(root, start)
    await waitFor(() => posted, 'the entry posted')
    // Many turns of the loop: the session got no reply and wrote nothing, and no audit event went out.
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r))
    expect(run.events.some((e) => e.type === 'audit' || e.type === 'sdk')).toBe(false)
    held.open()
    const events = await run.done
    const report = events.find((e) => e.type === 'sdk' && e.message.type === 'audits')
    expect(report?.type === 'sdk' && report.message.replies).toEqual([{ type: 'audit_ack', id: 0 }])
  })

  it.each([
    ['a 200 (not 204)', () => new Response(null, { status: 200 })],
    ['a network error', () => Promise.reject(new Error('connection reset'))],
  ])('%s from /audit/ denies the call: a nack, and no audit event', async (_, answer) => {
    root.egress.onAudit = answer as () => Response
    const events = await postRun(root, runStart({ prompt: 'audit:1' }))
    expect(events.some((e) => e.type === 'audit')).toBe(false)
    const report = events.find((e) => e.type === 'sdk' && e.message.type === 'audits')
    expect(report?.type === 'sdk' && report.message.replies).toEqual([{ type: 'audit_nack', id: 0, error: 'the Worker did not record the entry' }])
  })

  it('an entry sent after the run ended gets a nack at once (the session needs no timeout, and ends in time)', async () => {
    const start = runStart({ prompt: 'audit-after-end' })
    const events = await postRun(root, start)
    expect(events.some((e) => e.type === 'audit')).toBe(false)
    await waitFor(() => root.liveCount() === 0, 'the run to end')
    const reply = JSON.parse(readFileSync(join(root.users.dirs.get(start.chatId)!, 'audit-reply.json'), 'utf8'))
    expect(reply).toEqual({ type: 'audit_nack', id: 0, error: 'the run has ended' })
  })

  it('an entry read after its expiresAt is nacked and never written', async () => {
    const events = await postRun(root, runStart({ prompt: 'audit-expired' }))
    expect(events.some((e) => e.type === 'audit')).toBe(false)
    const report = events.find((e) => e.type === 'sdk' && e.message.type === 'audits')
    expect(report!.type === 'sdk' && report!.message.replies).toEqual([{ type: 'audit_nack', id: 0, error: 'the entry expired before the root read it' }])
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })

  it.each([
    ['back', -3_600_000, 'audit-expired', { type: 'audit_nack', id: 0, error: 'the entry expired before the root read it' }],
    ['forward', 3_600_000, 'audit:1', { type: 'audit_ack', id: 0 }],
  ])("the root's wall clock stepped an hour %s changes no expiry", async (_how, offset, prompt, reply) => {
    const real = Date.now.bind(Date)
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + offset)
    try {
      const events = await postRun(root, runStart({ prompt }))
      const report = events.find((e) => e.type === 'sdk' && e.message.type === 'audits')
      expect(report!.type === 'sdk' && report!.message.replies).toEqual([reply])
    } finally {
      spy.mockRestore()
    }
  })

  it('an entry that fails the schema (input over the cap) ends the session as protocol; nothing of it reaches the stream', async () => {
    const events = await postRun(root, runStart({ prompt: 'audit-bad' }))
    expect(events.some((e) => e.type === 'audit')).toBe(false)
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', reason: 'protocol' })])
  })
})

describe('deck previews on the wire (v8)', () => {
  // Ways it could fail, written first: the session is told previews aren't taken at a version that takes them.
  it.each([11, 10])('a run started at v%i: the session is told previews true, and the root passes on 1 file_preview', async (version) => {
    const events = await postRun(root, runStart({ prompt: 'preview', runId: `t_preview-v${version}`, chatId: `chat-preview-v${version}` }), version)
    expect(events.find((e) => e.type === 'sdk')).toMatchObject({ message: { type: 'previews', previews: true } })
    expect(events.filter((e) => e.type === 'file_preview')).toHaveLength(1)
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })
})

describe("a saved file's parts on the wire (v12)", () => {
  it.each([
    [12, 3],
    [11, undefined],
  ])('a run started at v%i: the root passes on file_saved with parts %s', async (version, parts) => {
    const events = await postRun(root, runStart({ prompt: 'parts', runId: `t_parts-v${version}`, chatId: `chat-parts-v${version}` }), version)
    expect(events.flatMap((e) => (e.type === 'file_saved' ? [e.parts] : []))).toEqual([parts])
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })

  it.each([
    ['parts', 12, []],
    ['parts', 11, ['protocol']],
    ['parts-unread', 12, ['unread']],
  ])('the root logs why a saved workbook has no count (%s at v%i): %j', async (prompt, version, whys) => {
    const runId = `t_log-${prompt}-v${version}`
    await postRun(root, runStart({ prompt, runId, chatId: `chat-log-${prompt}-v${version}` }), version)
    // The whole line: no file name in it.
    expect(root.logs.filter((l) => l.type === 'file_uncounted' && l.runId === runId)).toEqual(whys.map((why) => ({ type: 'file_uncounted', runId, protocol: version, why })))
  })
})

describe("a new chat's title on the wire (v9)", () => {
  it.each([11, 10])('a run started at v%i: the root passes on 1 title event', async (version) => {
    const events = await postRun(root, runStart({ prompt: 'title', runId: `t_title-v${version}`, chatId: `chat-title-v${version}` }), version)
    expect(events.filter((e) => e.type === 'title')).toEqual([expect.objectContaining({ type: 'title', text: 'Best sellers by channel' })])
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })

})

describe('the helper keys on the wire (v10 and v11)', () => {
  const sent = (events: RunEvent[]) => events.flatMap((e) => (e.type === 'audit' ? [e.entry] : []))
  // v9 is no longer spoken (v11 accepts [11, 10]), so every version a run can start at carries the helper keys.
  it.each([10, 11])('a run started at v%i: both entries keep agentId and inputSha256, on the AuditPost and on the audit event', async (version) => {
    const events = await postRun(root, runStart({ prompt: 'audit-helper', runId: `t_audit-helper-v${version}`, chatId: `chat-audit-helper-v${version}` }), version)
    const want = [
      { agentId: 'agent-7', inputSha256: '0'.repeat(64) },
      { agentId: null, inputSha256: '1'.repeat(64) },
    ]
    expect(sent(events).map((e) => ({ agentId: e.agentId, inputSha256: e.inputSha256 }))).toEqual(want)
    expect(root.egress.audits.filter((a) => a.turnId === `t_audit-helper-v${version}`).map((a) => ({ agentId: a.entry.agentId, inputSha256: a.entry.inputSha256 }))).toEqual(want)
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
  })

  it('a run started at v10 with no total in its fileCaps is admitted as it is', async () => {
    const start = runStart({ prompt: 'echo:m:1' })
    expect(start.fileCaps).not.toHaveProperty('maxAnswerBytes')
    await postRun(root, start, 10)
  })

  const base = runStart({ prompt: 'echo:m:1' })
  it.each([
    ['titleFrom', { titleFrom: 'What sold best last week?' }],
    ['fileCaps.maxAnswerBytes', { fileCaps: { ...base.fileCaps, maxAnswerBytes: 1_000_000 } }],
    ['webFetchTyped', { webFetchDomains: ['docs.example.com'], webFetchTyped: ['https://example.com/a'] }],
  ])('a start carrying %s is admitted at v10 and v11', async (_field, over) => {
    for (const v of [10, 11]) await postRun(root, runStart({ prompt: 'echo:m:1', runId: `t_field-v${v}`, chatId: `chat-field-v${v}`, ...over }), v)
  })
})
