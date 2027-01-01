// The chat socket and its authority (p3-design 4.2.5, 4.10; p3-w1.md "Socket expiry") on the BrandAgent's real SQLite,
// the real turn engine and scheduler, fake sockets and a fake clock. Expected values are literals written here (frame
// lines, close codes, lease ends from the design's numbers), or the test's own count of what it sent; nothing is read
// from sockets.ts. Ways it can fail, written down first:
//  1. the upgrade: a sign-in past `expMs` gets a socket; a window of 0 replays anything; a version this build doesn't
//     speak gets frames; a lease longer than min(expMs, 60 min), or the smoke member's past 15 minutes; a principal
//     that is neither a person nor the smoke member (the old Inhouse one, with or without a grant) gets a socket;
//  2. an attach: another person's run (a Member's or another Admin's, an Admin's socket included) or an unknown one
//     sends a frame, or an Admin's socket is refused differently from a Member's;
//  3. order: a socket sees a seq twice or out of order within one attach, misses one after a full re-attach, or gets a
//     live frame while its replay is still paging; two tabs on one run see different streams;
//  4. revocation: a removed member's socket stays open, or another member's closes; a lost `onMemberRemoved` is never
//     repaired; a lease runs out with no traffic and the socket stays open; a frame goes out
//     after the lease ended; a re-invited member stays refused forever;
//  5. a run token checks out on a chat other than its turn's.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { MEMBER, MIN, OTHER, SEC, T0, deferred, ev, inAgent, settle, ok } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { SocketPrincipal } from './sockets.ts'
import { hashRunToken } from './tokens.ts'
import type { FakeSocket } from './testing/fake-socket.ts'
import { runAuthoritySweep } from './authority.ts'
import { createAgentTables } from './schema.ts'
import type { LiveList } from '../../../shared/contract/keys.ts'
import { LIVE_HOLD_MAX_CHARS } from './live-order.ts'

const HOUR = 60 * MIN
const owner: SocketPrincipal = { kind: 'person', memberId: MEMBER, role: 'member', expMs: T0 + 2 * HOUR }
const other: SocketPrincipal = { ...owner, memberId: OTHER }
const admin: SocketPrincipal = { ...owner, memberId: 'm_admin', role: 'admin' }
const admin2: SocketPrincipal = { ...owner, memberId: 'm_admin2', role: 'admin' }
const smoke: SocketPrincipal = { kind: 'smoke', memberId: 'm_smoke', role: null, expMs: null }

/** A live run of `MEMBER` in chat c1 with seqs 1-3 stored: run.started, turn.queued, turn.started. */
async function liveRun(h: Harness, chat = 'c1', key = 'key-sock1') {
  const a = ok(await h.submit(chat, key))
  await settle()
  h.push(a.turnId, ev.started())
  return a
}
const accepted = (h: Harness, p: SocketPrincipal): FakeSocket => {
  const { ws, answer } = h.connect(p)
  if (!ws) throw new Error(`not accepted: ${JSON.stringify(answer)}`)
  return ws
}
const attach = (h: Harness, ws: FakeSocket, runId: string, fromSeq = 0) => h.say(ws, { type: 'attach', runId, fromSeq })

describe('the upgrade (4.10, socket expiry)', () => {
  it('a sign-in past its end is refused; a window of 0 closes 4401 at once', () => inAgent(async h => {
    expect(h.connect({ ...owner, expMs: T0 - 1 }).answer).toEqual({ refuse: 'unauthorized' })
    expect(h.connect({ ...owner, expMs: T0 }).answer).toEqual({ close: 4401, reason: 'reauth' })
    expect(h.sockets).toEqual([])
  }))

  it('a version this build does not speak, or none, closes 4409', () => inAgent(async h => {
    for (const v of ['3', '0', 'one', '', null]) expect(h.connect(owner, v).answer, String(v)).toEqual({ close: 4409, reason: 'version' })
  }))

  it('a missing or malformed principal is refused', () => inAgent(async h => {
    expect(h.hub.open(null, '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open('{not json', '1')).toEqual({ refuse: 'unauthorized' })
    // The old Inhouse principal, with or without its grant (one door), a person without an expiry, a smoke member with one,
    // and a person still carrying the old grant fields.
    const oldInhouse = { kind: 'inhouse', memberId: 'm_inhouse', role: null, expMs: T0 + 2 * HOUR }
    expect(h.hub.open(JSON.stringify(oldInhouse), '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open(JSON.stringify({ ...oldInhouse, grantId: 'g_live', grantEndsAtMs: T0 + 20 * MIN, requestId: 'r' }), '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open(JSON.stringify({ ...owner, grantId: null, grantEndsAtMs: null }), '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open(JSON.stringify({ ...owner, expMs: null }), '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open(JSON.stringify({ ...smoke, expMs: T0 + HOUR }), '1')).toEqual({ refuse: 'unauthorized' })
    expect(h.hub.open(JSON.stringify({ ...owner, extra: 1 }), '1')).toEqual({ refuse: 'unauthorized' })
  }))

  it('keeps the upgrade\'s request id on the socket for its log lines; a malformed one is not kept', () => inAgent(async h => {
    const kept = h.hub.open(JSON.stringify(owner), '1', 'b5c1e2a0-0000-4000-8000-000000000001')
    expect(kept).toMatchObject({ accept: { requestId: 'b5c1e2a0-0000-4000-8000-000000000001' } })
    for (const bad of ['', 'has space', 'x'.repeat(65), null]) {
      const a = h.hub.open(JSON.stringify(owner), '1', bad)
      expect('accept' in a && a.accept, String(bad)).not.toHaveProperty('requestId')
    }
  }))

  it('leases: min(expMs, now + 60 min); the smoke member 15 minutes', () => inAgent(async h => {
    const lease = (p: SocketPrincipal) => {
      const a = h.connect(p).answer
      return 'accept' in a ? { lease: a.accept.leaseEndsMs - T0, tags: a.tags } : a
    }
    expect(lease(owner)).toEqual({ lease: 60 * MIN, tags: [`m:${MEMBER}`] })
    expect(lease({ ...owner, expMs: T0 + 10 * MIN })).toEqual({ lease: 10 * MIN, tags: [`m:${MEMBER}`] })
    expect(lease(smoke)).toEqual({ lease: 15 * MIN, tags: ['m:m_smoke'] })
  }))

  it('a removed member is closed at the upgrade', () => inAgent(async h => {
    h.core.onMemberRemoved(OTHER)
    expect(h.connect(other).answer).toEqual({ close: 4401, reason: 'reauth' })
  }))
})

describe('attach (4.2.5, 4.10)', () => {
  it('the owner gets the stored frames after fromSeq, then attached; then live frames', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId)
    expect(ws.take()).toEqual(['frame 1 run.started', 'frame 2 turn.queued', 'frame 3 turn.started', 'attached 3 live'])
    h.push(a.turnId, ev.text('hello'))
    expect(ws.take()).toEqual(['frame 4 part'])
    await attach(h, ws, a.runId, 2)
    expect(ws.take()).toEqual(['frame 3 turn.started', 'frame 4 part', 'attached 4 live'])
    // The frame is the design's envelope.
    await attach(h, ws, a.runId, 3)
    expect(ws.out[0]).toEqual({ type: 'frame', frame: expect.objectContaining({ v: 1, chatId: 'c1', runId: a.runId, seq: 4, at: { iso: new Date(T0).toISOString(), ms: T0 } }) })
  }))

  it('another person\'s run, an Admin\'s view of it and an unknown run are all not_found, with no frame', () => inAgent(async h => {
    const a = await liveRun(h)
    for (const p of [other, admin, admin2]) {
      const ws = accepted(h, p)
      await attach(h, ws, a.runId)
      await attach(h, ws, 'r_AAAAAAAAAAAAAAAAAAAAAA')
      expect(ws.take(), p.memberId).toEqual(['refused not_found', 'refused not_found'])
      h.push(a.turnId, ev.text('still private'))
      expect(ws.take(), p.memberId).toEqual([])
    }
  }))

  it('detach stops the frames of that run', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId, 3)
    expect(ws.take()).toEqual(['attached 3 live'])
    await h.say(ws, { type: 'detach', runId: a.runId })
    h.push(a.turnId, ev.text('unseen'))
    expect(ws.take()).toEqual([])
  }))

  it('a message that is not the contract changes nothing', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    const quiet = { warn: console.warn }
    console.warn = () => {}
    try {
      await h.hub.message(ws, 'not json')
      await h.say(ws, { type: 'attach', runId: a.runId, fromSeq: -1 })
      await h.say(ws, { type: 'subscribe', runId: a.runId })
    } finally {
      console.warn = quiet.warn
    }
    expect(ws.take()).toEqual([])
    expect(ws.closed).toBeNull()
  }))

  it('a socket follows at most 100 runs (its cursors fit the 16 KB attachment)', () => inAgent(async h => {
    const ws = accepted(h, owner)
    const runs: string[] = []
    for (let i = 0; i < 101; i++) {
      const id = `r_${String(i).padStart(22, 'A')}`
      h.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms) VALUES (?, ?, ?, 'ended', 0, ?)", id, `c${i}`, MEMBER, T0)
      runs.push(id)
    }
    for (const id of runs) await attach(h, ws, id)
    const lines = ws.take()
    expect(lines.filter(l => l === 'attached 0 ended')).toHaveLength(100)
    expect(lines.at(-1)).toBe('refused rate_limited')
  }))

  it('an attach after expMs (refused on attach as on upgrade) closes 4401 with no frame', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, { ...owner, expMs: T0 + 10 * SEC })
    h.clock.now = T0 + 11 * SEC
    await attach(h, ws, a.runId)
    expect(ws.out).toEqual([])
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
  }))

  // One door (plan 2.5): an Admin's socket is refused exactly as a Member's on a run that isn't theirs, a Member's,
  // another Admin's or a routine's (the routine principal's, `m_system`), live or ended, with no frame then or later; its
  // own run still streams.
  it("an Admin's socket gets the same refusal as a Member's on a Member's run, another Admin's run and a routine's run", () => inAgent(async h => {
    const mine = await liveRun(h)
    const theirs = ok(await h.submit('c_adm2', 'key-adm2a', { member: admin2.memberId }))
    await settle()
    h.push(theirs.turnId, ev.started())
    // A routine's run, as the routine principal leaves it: sent, then owned by `m_system` (the tick submits as it).
    const routine = ok(await h.submit('rc_routine', 'key-rtn01', { member: 'm_rt_creator' }))
    await settle()
    h.sql.exec("UPDATE runs SET owner_id = 'm_system' WHERE run_id = ?", routine.runId)
    h.sql.exec("UPDATE turns SET owner_id = 'm_system' WHERE turn_id = ?", routine.turnId)
    h.push(routine.turnId, ev.started())
    const ownAdmin = ok(await h.submit('c_adm1', 'key-adm1a', { member: admin.memberId }))
    await settle()
    h.push(ownAdmin.turnId, ev.started())
    const turnOf = new Map([[mine.runId, mine.turnId], [theirs.runId, theirs.turnId], [routine.runId, routine.turnId]])
    for (const runId of [mine.runId, theirs.runId, routine.runId]) {
      const asMember = accepted(h, other)
      const asAdmin = accepted(h, admin)
      await attach(h, asMember, runId)
      await attach(h, asAdmin, runId)
      const memberSaw = asMember.take()
      expect(memberSaw, runId).toEqual(['refused not_found'])
      expect(asAdmin.take(), runId).toEqual(memberSaw)
      h.push(turnOf.get(runId)!, ev.text('private'))
      expect(asMember.take(), runId).toEqual([])
      expect(asAdmin.take(), runId).toEqual([])
    }
    const ws = accepted(h, admin)
    await attach(h, ws, ownAdmin.runId)
    expect(ws.take()).toEqual(['frame 1 run.started', 'frame 2 turn.queued', 'frame 3 turn.started', 'attached 3 live'])
  }))
})

describe('order (4.2.5)', () => {
  it('two tabs sending into one chat both see every seq once, in order', () => inAgent(async h => {
    const a = await liveRun(h)
    const t1 = accepted(h, owner)
    const t2 = accepted(h, owner)
    await attach(h, t1, a.runId)
    await attach(h, t2, a.runId, 2)
    const b = ok(await h.submit('c1', 'key-tab2'))
    const c = ok(await h.submit('c1', 'key-tab1'))
    expect([b.runId, c.runId]).toEqual([a.runId, a.runId])
    h.push(a.turnId, ev.text('one'), ev.text('two'))
    expect(t1.seqs()).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(t2.seqs()).toEqual([3, 4, 5, 6, 7])
    expect(t1.lines().slice(4)).toEqual(['frame 4 turn.queued', 'frame 5 turn.queued', 'frame 6 part', 'frame 7 part'])
  }))

  it('a long replay pages by re-attach, and live frames wait for the socket to catch up', () => inAgent(async h => {
    const a = await liveRun(h)
    for (let i = 0; i < 7; i++) h.push(a.turnId, ev.text(`p${i}`))
    // Seqs 1-10 are stored; bursts of 4.
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId)
    expect(ws.take()).toEqual(['frame 1 run.started', 'frame 2 turn.queued', 'frame 3 turn.started', 'frame 4 part', 'attached 10 live'])
    // A live event while the socket is at 4: it catches up from the store by its cursor (one burst), not the live one.
    h.push(a.turnId, ev.text('live'))
    expect(ws.seqs()).toEqual([5, 6, 7, 8])
    ws.take()
    // The client re-attaches from its last contiguous seq, as `attached.lastSeq` (10) is ahead of it.
    await attach(h, ws, a.runId, 8)
    expect(ws.take()).toEqual(['frame 9 part', 'frame 10 part', 'frame 11 part', 'attached 11 live'])
    h.push(a.turnId, ev.text('caught up'))
    expect(ws.take()).toEqual(['frame 12 part'])
  }, { burst: 4 }))

  // A tab that reconnects at any point of the replay-to-live handoff, while events keep coming (W7's socket spec at
  // unit level). The client is W5's rule: take seq c+1, drop seq <= c, attach again from c when `attached.lastSeq` > c
  // or after a reconnect. The oracle is the test's own count of events, never the hub's numbers.
  const op = fc.oneof(
    fc.record({ kind: fc.constant('event' as const), n: fc.integer({ min: 1, max: 3 }) }),
    fc.record({ kind: fc.constant('reconnect' as const) }),
    fc.record({ kind: fc.constant('reattach' as const) }),
    fc.record({ kind: fc.constant('second' as const), events: fc.integer({ min: 0, max: 3 }) }),
  )
  test.prop([fc.array(op, { minLength: 1, maxLength: 25 }), fc.integer({ min: 1, max: 5 })], { numRuns: 30 })(
    'every seq once and in order per attach, and all of them in the end',
    (ops, burst) => inAgent(async h => {
      const a = await liveRun(h)
      let expected = 3
      // Each tab: its socket, its contiguous seq, and the frames of its current attach.
      const tab = (p: SocketPrincipal) => ({ p, ws: accepted(h, p), c: 0, epoch: [] as number[], lastSeq: 0 })
      const tabs = [tab(owner), tab(owner)]
      const read = (t: ReturnType<typeof tab>) => {
        for (const m of t.ws.out.splice(0)) {
          if (m.type === 'frame') {
            t.epoch.push(m.frame.seq)
            if (m.frame.seq === t.c + 1) t.c++
            else expect(m.frame.seq, 'no gap inside an attach').toBeLessThanOrEqual(t.c)
          } else if (m.type === 'attached') t.lastSeq = m.lastSeq
          else if (m.type === 'refused') throw new Error(`refused ${m.code}`)
        }
      }
      const attachTab = async (t: ReturnType<typeof tab>) => {
        const from = t.c
        t.epoch = []
        await attach(h, t.ws, a.runId, from)
        read(t)
        // Within one attach, the frames are from+1, from+2, ... with nothing skipped or repeated.
        expect(t.epoch).toEqual(t.epoch.map((_, i) => from + 1 + i))
      }
      for (const t of tabs) await attachTab(t)
      for (const o of ops) {
        if (o.kind === 'event') {
          for (let i = 0; i < o.n; i++) h.push(a.turnId, ev.text(`e${expected}`))
          expected += o.n
          tabs.forEach(read)
        } else if (o.kind === 'reconnect') {
          tabs[0].ws.gone = true
          tabs[0].ws = accepted(h, owner)
          await attachTab(tabs[0])
        } else if (o.kind === 'reattach') {
          await attachTab(tabs[0])
        } else {
          // The second tab: events land, then it attaches again from where it is.
          for (let i = 0; i < o.events; i++) h.push(a.turnId, ev.text(`i${expected + i}`))
          expected += o.events
          tabs.forEach(read)
          await attachTab(tabs[1])
        }
      }
      // The client's own rule: attach again while the server says it holds more.
      for (const t of tabs) {
        for (let i = 0; i < 100 && (t.lastSeq > t.c || t.c < expected); i++) await attachTab(t)
        expect(t.c, 'every event reached the tab').toBe(expected)
      }
    }, { burst }),
  )
})

describe('revocation (4.10)', () => {
  it('removal closes that member\'s sockets 4401 and fences their turns; another member\'s socket stays', () => inAgent(async h => {
    const a = await liveRun(h)
    const mine = [accepted(h, owner), accepted(h, owner)]
    const theirs = accepted(h, other)
    await attach(h, mine[0], a.runId)
    mine[0].take()
    h.core.onMemberRemoved(MEMBER)
    expect(mine.map(w => w.closed)).toEqual([{ code: 4401, reason: 'reauth' }, { code: 4401, reason: 'reauth' }])
    expect(theirs.closed).toBeNull()
    expect(h.turn(a.turnId).fenced).toBe(1)
    // The fence's events go to no closed socket.
    expect(mine[0].out).toEqual([])
  }))

  it('a frame due after the lease ended is not sent: the socket closes 4401 instead', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId, 3)
    ws.take()
    h.clock.now = T0 + 60 * MIN
    h.push(a.turnId, ev.text('too late'))
    expect(ws.out).toEqual([])
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
  }))

  it('an attachment of an old Inhouse socket (one door) closes 4401 at its next frame, and no frame is sent', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId, 3)
    ws.take()
    // As a socket accepted before one door would carry it: the attachment the runtime kept, hand-written.
    const att = ws.deserializeAttachment() as Record<string, unknown>
    ws.serializeAttachment({ ...att, p: { kind: 'inhouse', memberId: 'm_inhouse', role: null, expMs: T0 + 2 * HOUR } })
    h.push(a.turnId, ev.text('not for the team'))
    expect(ws.out).toEqual([])
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
  }))

  it('the smoke member\'s socket closes 4401 at 15 minutes with no traffic (the sweep wakes at the lease end)', () => inAgent(async h => {
    const ws = accepted(h, smoke)
    await h.tick(15 * MIN - 1)
    expect(ws.closed).toBeNull()
    await h.tick(1)
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
  }))
})

describe('the authority sweep (4.10, D1)', () => {
  const db = env.DB
  const member = async (id: string, status: 'active' | 'removed', removedAt: number | null) => {
    await db.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, name, email_norm, subject, rev, created_at_ms, removed_at_ms) VALUES (?, 'person', 'member', ?, 'Test', ?, ?, 1, 0, ?)")
      .bind(id, status, `${id}@example.test`, `sub-${id}`, removedAt).run()
  }
  const inSet = (h: Harness, kind: string) => h.sql.exec<{ id: string }>('SELECT id FROM authority WHERE kind = ? ORDER BY id', kind).toArray().map(r => r.id)
  const sweepDue = (h: Harness) => h.dueTasks().find(t => t.id === 'authority-sweep')?.due_at_ms ?? null

  // One door (plan 5.3): an object made before keeps its old CHECK and may hold ended-grant rows and `grant-expiry`
  // tasks (a task of a kind the registry no longer knows would be quarantined and turn the runs signal red).
  it('an object made before one door loses its grant rows and grant-expiry tasks at start, every start; members stay', () => inAgent(async h => {
    expect(() => h.sql.exec("INSERT INTO authority (kind, id, at_ms) VALUES ('grant', 'g_new', 0)"), 'a new object has no grant set').toThrow()
    h.sql.exec('DROP TABLE authority')
    h.sql.exec(`CREATE TABLE authority (kind TEXT NOT NULL CHECK (kind IN ('member', 'grant')), id TEXT NOT NULL,
      at_ms INTEGER NOT NULL, PRIMARY KEY (kind, id))`)
    const seed = () => {
      h.sql.exec("INSERT OR IGNORE INTO authority (kind, id, at_ms) VALUES ('grant', 'g_old', ?), ('member', 'm_gone', ?)", T0, T0)
      h.sql.exec(`INSERT OR IGNORE INTO due_tasks (id, kind, gen, due_at_ms, attempts, state) VALUES
        ('grant-expiry:g_old', 'grant-expiry', 1, ?, 0, 'ready'), ('grant-expiry:g_q', 'grant-expiry', 1, ?, 10, 'quarantined')`, T0 + HOUR, T0)
    }
    const authority = () => h.sql.exec<{ kind: string; id: string }>('SELECT kind, id FROM authority ORDER BY kind, id').toArray()
    const grantTasks = () => h.sql.exec<{ id: string }>("SELECT id FROM due_tasks WHERE kind = 'grant-expiry'").toArray()
    for (let start = 0; start < 2; start++) {
      seed()
      createAgentTables(h.sql)
      expect(authority(), `start ${start}`).toEqual([{ kind: 'member', id: 'm_gone' }])
      expect(grantTasks(), `start ${start}`).toEqual([])
    }
  }))

  it('a lost onMemberRemoved is repaired by the sweep: the socket closes 4401, the turn is fenced', () => inAgent(async h => {
    const id = `m_lost${Math.random().toString(36).slice(2, 8)}`
    const p: SocketPrincipal = { ...owner, memberId: id }
    const a = ok(await h.submit('c1', 'key-lost1', { member: id }))
    await settle()
    const ws = accepted(h, p)
    await member(id, 'removed', T0 + SEC)
    // The sweep runs every 5 minutes while a socket or a turn exists.
    expect(sweepDue(h)).toBe(T0 + 5 * MIN)
    await h.tick(5 * MIN)
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
    expect(inSet(h, 'member')).toContain(id)
    expect(h.turn(a.turnId).fenced).toBe(1)
  }))

  it('a re-invited member leaves the removed set at the next sweep and can send again', () => inAgent(async h => {
    const id = `m_back${Math.random().toString(36).slice(2, 8)}`
    await member(id, 'removed', T0)
    h.core.onMemberRemoved(id)
    expect(ok(await h.submit('c7', 'key-busy1')).position).toBe('starting')
    expect(await h.submit('c8', 'key-back1', { member: id })).toEqual({ refused: { code: 'forbidden', reason: 'removed' } })
    await member(id, 'active', null)
    h.clock.now += SEC
    await h.tick(5 * MIN)
    expect(inSet(h, 'member')).not.toContain(id)
    expect(ok(await h.submit('c8', 'key-back2', { member: id })).position).toBe('starting')
  }))

  it('the sweep stops once no socket and no turn is left, and a new socket wakes it', () => inAgent(async h => {
    const ws = accepted(h, owner)
    expect(sweepDue(h)).toBe(T0 + 5 * MIN)
    ws.gone = true
    await h.tick(5 * MIN)
    expect(sweepDue(h)).toBeNull()
    accepted(h, smoke)
    expect(sweepDue(h)).toBe(T0 + 10 * MIN)
  }))
})

describe('run tokens stay on their own chat', () => {
  it('a token checks out with its turn\'s chat and session only, whatever else is live', () => inAgent(async h => {
    const minted: string[] = []
    const mint = h.tokens.mint.bind(h.tokens)
    h.tokens.mint = async (g, now) => { const t = await mint(g, now); minted.push(t); return t }
    const a = await liveRun(h, 'chat-a', 'key-tok-a')
    const b = await liveRun(h, 'chat-b', 'key-tok-b')
    expect(minted).toHaveLength(2)
    const grantA = h.core.checkRunToken(await hashRunToken(minted[0]), 'store')
    const grantB = h.core.checkRunToken(await hashRunToken(minted[1]), 'files')
    expect(grantA).toMatchObject({ chatId: 'chat-a', turnId: a.turnId, sessionId: h.turn(a.turnId).session_id })
    expect(grantB).toMatchObject({ chatId: 'chat-b', turnId: b.turnId, sessionId: h.turn(b.turnId).session_id })
    expect(h.turn(a.turnId).session_id).not.toBe(h.turn(b.turnId).session_id)
  }))
})

// Round 1 fold (#166 reviews, p3-w1-pr4-fold-r1.md). Ways it can fail, written down first:
//  1. a re-invited member stays refused when nothing else keeps the sweep running (O1/F1), also after a sweep whose
//     read predates the re-invite (interleaving B);
//  2. the sweep takes a member out of the removed set although a removal landed during its read (O2/F2), or misses a
//     removal committed between two sweeps' reads (F3);
//  3. (gone with the support grant: the Inhouse attach and its awaited line);
//  4. a quarantined sweep never comes back, or a D1 outage keeps an idle expired socket open (O4/F5);
//  5. a cursor is set past the run's last seq and later events never go out (F7).
describe('round 1 fold', () => {
  const db = env.DB
  const member = async (id: string, status: 'active' | 'removed', removedAt: number | null) => {
    await db.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, name, email_norm, subject, rev, created_at_ms, removed_at_ms) VALUES (?, 'person', 'member', ?, 'Test', ?, ?, 1, 0, ?)")
      .bind(id, status, `${id}@example.test`, `sub-${id}`, removedAt).run()
  }
  const inSet = (h: Harness) => h.sql.exec<{ id: string }>("SELECT id FROM authority WHERE kind = 'member'").toArray().map(r => r.id)
  const sweepTask = (h: Harness) => h.sql.exec<{ due_at_ms: number; state: string }>("SELECT due_at_ms, state FROM due_tasks WHERE id = 'authority-sweep'").toArray()[0] ?? null
  const rid = (prefix: string) => `${prefix}${Math.random().toString(36).slice(2, 8)}`
  const deps = (h: Harness, d: D1Database = db) => ({
    sql: h.sql, db: d, scheduler: h.sched, now: () => h.clock.now, sockets: h.hub,
    onMemberRemoved: (id: string) => h.core.onMemberRemoved(id),
  })
  /** The sweep with its D1 batch held after the read ran (the read is taken; the writes wait). */
  const gatedSweep = (h: Harness) => {
    const gate = deferred()
    const read = deferred()
    const gdb = { prepare: (q: string) => db.prepare(q), batch: async (b: D1PreparedStatement[]) => { const r = await db.batch(b); read.resolve(); await gate.promise; return r } } as unknown as D1Database
    const run = runAuthoritySweep(deps(h, gdb))
    return { read: read.promise, release: () => gate.resolve(), run }
  }

  it('a re-invited member with nothing else open: the refused send runs the sweep at once, then they are admitted', () => inAgent(async h => {
    const id = rid('m_ri')
    await member(id, 'removed', T0)
    h.core.onMemberRemoved(id)
    await member(id, 'active', null)
    h.clock.now += SEC
    expect(sweepTask(h)).toBeNull()
    expect(await h.submit('c_ri', 'key-ri01', { member: id })).toEqual({ refused: { code: 'forbidden', reason: 'removed' } })
    expect(sweepTask(h)).toEqual({ due_at_ms: T0 + SEC, state: 'ready' })
    await h.tick(0)
    expect(inSet(h)).not.toContain(id)
    expect(ok(await h.submit('c_ri', 'key-ri02', { member: id })).position).toBe('starting')
  }))

  it('a re-invited member with nothing else open: the refused upgrade runs the sweep at once, then it is accepted', () => inAgent(async h => {
    const id = rid('m_ru')
    await member(id, 'removed', T0)
    h.core.onMemberRemoved(id)
    await member(id, 'active', null)
    h.clock.now += SEC
    const p = { ...owner, memberId: id }
    expect(h.connect(p).answer).toEqual({ close: 4401, reason: 'reauth' })
    expect(sweepTask(h)).toEqual({ due_at_ms: T0 + SEC, state: 'ready' })
    await h.tick(0)
    expect(h.connect(p).ws).not.toBeNull()
  }))

  it('interleaving B: removal (call lost), sweep read, re-invite, sweep write: the next refusal repairs it', () => inAgent(async h => {
    const id = rid('m_b')
    await member(id, 'removed', T0)
    const g = gatedSweep(h)
    await g.read
    await member(id, 'active', null)
    h.clock.now += SEC
    g.release()
    await g.run
    expect(inSet(h), 'the stale read put them in').toContain(id)
    expect(sweepTask(h), 'nothing open: no sweep comes back by itself').toBeNull()
    h.clock.now += SEC
    expect(await h.submit('c_b', 'key-b0001', { member: id })).toEqual({ refused: { code: 'forbidden', reason: 'removed' } })
    await h.tick(0)
    expect(inSet(h)).not.toContain(id)
    expect(ok(await h.submit('c_b', 'key-b0002', { member: id })).position).toBe('starting')
  }))

  for (const advance of [0, SEC]) {
    it(`interleaving C: re-invited, sweep read, removed again with its call (clock +${advance}), sweep write: stays removed`, () => inAgent(async h => {
      const id = rid('m_c')
      await member(id, 'removed', T0 - HOUR)
      h.core.onMemberRemoved(id)
      await member(id, 'active', null)
      h.clock.now += SEC
      const g = gatedSweep(h)
      await g.read
      h.clock.now += advance
      await member(id, 'removed', h.clock.now)
      h.core.onMemberRemoved(id)
      g.release()
      await g.run
      expect(inSet(h)).toContain(id)
    }))
  }

  it('a removal committed while one sweep read is seen by the next sweep (the read overlaps its cursor)', () => inAgent(async h => {
    const id = rid('m_ov')
    h.clock.now += HOUR
    const g = gatedSweep(h)
    await g.read
    // Stamped just before the first read, committed after it.
    await member(id, 'removed', h.clock.now - SEC)
    g.release()
    await g.run
    expect(inSet(h)).not.toContain(id)
    h.clock.now += 5 * MIN
    await runAuthoritySweep(deps(h))
    expect(inSet(h)).toContain(id)
  }))

  it('a quarantined sweep is revived by the next send and by the next socket', () => inAgent(async h => {
    const quarantine = () => h.sql.exec("INSERT OR REPLACE INTO due_tasks (id, kind, gen, due_at_ms, attempts, state) VALUES ('authority-sweep', 'authority-sweep', 7, ?, 10, 'quarantined')", T0)
    quarantine()
    ok(await h.submit('c_q', 'key-q0001'))
    expect(sweepTask(h)).toEqual({ due_at_ms: T0 + 5 * MIN, state: 'ready' })
    quarantine()
    accepted(h, smoke)
    expect(sweepTask(h)).toEqual({ due_at_ms: T0 + 5 * MIN, state: 'ready' })
  }))

  it('D1 failing: the sweep still closes an idle socket whose lease ended', () => inAgent(async h => {
    const ws = accepted(h, { ...owner, expMs: T0 + 2 * MIN })
    h.clock.now = T0 + 2 * MIN
    const down = { prepare: (q: string) => db.prepare(q), batch: async () => { throw new Error('D1 down') } } as unknown as D1Database
    await expect(runAuthoritySweep(deps(h, down))).rejects.toThrow('D1 down')
    expect(ws.closed).toEqual({ code: 4401, reason: 'reauth' })
  }))

  it('an attach from past the run\'s last seq starts at the last seq, so the next event goes out', () => inAgent(async h => {
    const a = await liveRun(h)
    const ws = accepted(h, owner)
    await attach(h, ws, a.runId, 99)
    expect(ws.take()).toEqual(['attached 3 live'])
    h.push(a.turnId, ev.text('next'))
    expect(ws.take()).toEqual(['frame 4 part'])
  }))
})

describe('live notices (names only, two audiences)', () => {
  const notices = (ws: FakeSocket) => { const n = ws.notices; ws.notices = []; return n }

  it("a run's start reaches its owner's sockets only: run.started and the chat list; its end the chat list again", () => inAgent(async h => {
    const mine = [accepted(h, owner), accepted(h, owner)]
    const others = [accepted(h, other), accepted(h, admin)]
    h.pool.placeAnswer = { refused: 'rejected', status: 400 }
    const a = ok(await h.submit('c1', 'key-live1'))
    await settle()
    expect(h.events(a.runId).at(-1)).toMatchObject({ type: 'run.finished' })
    for (const ws of mine) {
      expect(notices(ws)).toEqual([
        { type: 'run.started', runId: a.runId, chatId: 'c1' },
        { type: 'changed', lists: ['chat'] },
        { type: 'changed', lists: ['chat'] },
        { type: 'changed', lists: ['usage'] },
      ])
      // Nothing of the run's own stream: the socket follows no run.
      expect(ws.out).toEqual([])
    }
    // Everyone else hears only that the month's spending moved (the team's list), nothing of the run or its chat.
    for (const ws of others) expect(notices(ws)).toEqual([{ type: 'changed', lists: ['usage'] }])
  }))

  it('a shared list goes to every socket, a person list to its owner only; each name once, unknown names dropped', () => inAgent(async h => {
    const mine = accepted(h, owner)
    const theirs = accepted(h, other)
    h.hub.changed(['routines', 'chat', 'routines', 'members'], MEMBER)
    expect(notices(mine)).toEqual([{ type: 'changed', lists: ['members', 'routines'] }, { type: 'changed', lists: ['chat'] }])
    expect(notices(theirs)).toEqual([{ type: 'changed', lists: ['members', 'routines'] }])
    // No owner (the system's work): a person list goes nowhere. A name outside the closed list never reaches a socket.
    h.hub.changed(['chat'], null)
    h.hub.changed(['nope' as LiveList], MEMBER)
    expect([notices(mine), notices(theirs)]).toEqual([[], []])
    // A person's own settings are theirs alone, like their chats; the permissions and the channels are the team's.
    h.hub.changed(['personal', 'permissions', 'channels'], MEMBER)
    expect(notices(mine)).toEqual([{ type: 'changed', lists: ['permissions', 'channels'] }, { type: 'changed', lists: ['personal'] }])
    expect(notices(theirs)).toEqual([{ type: 'changed', lists: ['permissions', 'channels'] }])
  }))

  it("the files a Library delete or restore named go with the team's lists, to every socket of every person", () => inAgent(async h => {
    const tabs = [accepted(h, owner), accepted(h, owner), accepted(h, other), accepted(h, admin)]
    const files = { ids: ['f_AAAAAAAAAAAAAAAAAAAAAA'], deleted: true }
    h.hub.changed(['library', 'activity'], MEMBER, undefined, files)
    for (const ws of tabs) expect(notices(ws)).toEqual([{ type: 'changed', lists: ['library', 'activity'], files }])
  }))

  it('a socket past its lease is closed 4401 and told nothing; a socket gone from the runtime stops nobody else', () => inAgent(async h => {
    const short = accepted(h, { ...owner, expMs: T0 + 10 * MIN })
    const gone = accepted(h, other)
    const fine = accepted(h, admin)
    // Listed by the runtime, but its send throws (the browser side went away mid-notice).
    gone.closed = { code: 1006, reason: '' }
    h.clock.now += 10 * MIN
    h.hub.changed(['library'], null)
    expect(short.closed).toEqual({ code: 4401, reason: 'reauth' })
    expect(notices(short)).toEqual([])
    expect(notices(fine)).toEqual([{ type: 'changed', lists: ['library'] }])
  }))

  it("a question asked or settled tells every socket Approvals changed", () => inAgent(async h => {
    const a = await liveRun(h)
    const theirs = accepted(h, admin)
    const mine = accepted(h, owner)
    h.core.questionAsked(a.turnId, 'c1', 'q_live')
    h.core.questionUpdated('c1', 'q_live', 'answered')
    const told = (chats: string[]) => ({ type: 'changed', lists: ['notifications', 'approvals'], chats })
    // A chat is its owner's alone: the team hears that none of theirs is concerned, never which chat it was.
    expect(notices(theirs)).toEqual([told([]), told([])])
    expect(notices(mine).filter(n => n.type === 'changed' && n.lists.includes('approvals'))).toEqual([told(['c1']), told(['c1'])])
    // No chat, or one a person doesn't own (the system's): no one is told a chat, so every chat they hold may be stale.
    h.hub.changed(['approvals'], null, { chatId: 'c_sys', ownerId: null })
    expect(notices(theirs)).toEqual([{ type: 'changed', lists: ['approvals'] }])
  }))
})

// The live lane (the runner's live frames, through `liveFrames`). Ways it can fail, written down first: a v1 socket gets a
// live frame (or a stored frame stamped with a version it doesn't speak); a frame reaches a socket before the stored
// event the runner made before it, or after one the runner made after it; a frame of another turn's token, or of an ended
// turn, is sent; a socket still paging its replay gets one.
describe('live frames (the live lane)', () => {
  const text = (offset: number, t: string, after: number) => ({ kind: 'text' as const, block: 0, offset, text: t, after })
  /** Every run token minted from here on, in order (an attempt's token is the next one). */
  function minting(h: Harness): string[] {
    const minted: string[] = []
    const mint = h.tokens.mint.bind(h.tokens)
    h.tokens.mint = async (g, now) => { const t = await mint(g, now); minted.push(t); return t }
    return minted
  }
  const lives = (ws: FakeSocket) => ws.out.filter(m => m.type === 'live')
  /** A live run of MEMBER with its run token, and one v2 and one v1 socket following it, caught up. */
  async function following(h: Harness) {
    const minted = minting(h)
    const a = await liveRun(h)
    const v2 = h.connect(owner, '2').ws!
    const v1 = accepted(h, owner)
    await attach(h, v2, a.runId)
    await attach(h, v1, a.runId)
    v2.take()
    v1.take()
    return { a, v2, v1, hash: await hashRunToken(minted[0]!) }
  }

  it("a v2 socket gets them in the runner's order around the stored events; a v1 socket none, each stamped its own version", () => inAgent(async h => {
    const { a, v2, v1, hash } = await following(h)
    // The runner's last stored event (seq 0, started) is in: sent at once.
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(0, 'Hel', 0)] })).toEqual({ followed: true })
    expect(v2.out).toEqual([{ type: 'live', runId: a.runId, frames: [{ kind: 'text', turnId: a.turnId, block: 0, offset: 0, text: 'Hel' }] }])
    v2.take()
    // Made after the runner's stored event 1, which isn't in yet: it waits for it, and goes right after it.
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(3, 'lo', 1)] })).toEqual({ followed: true })
    expect(v2.take()).toEqual([])
    h.push(a.turnId, ev.text('Hello'))
    expect(v2.out.map(m => (m.type === 'frame' ? `frame v${m.frame.v} ${(m.frame.event as { type: string }).type}` : m.type))).toEqual(['frame v2 part', 'live'])
    v2.take()
    // Made before stored event 1, which is out already and holds those words: dropped.
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(5, '!', 0)] })).toEqual({ followed: true })
    expect(v2.take()).toEqual([])
    expect(v1.out.map(m => (m.type === 'frame' ? `frame v${m.frame.v} ${(m.frame.event as { type: string }).type}` : m.type))).toEqual(['frame v1 part'])
  }))

  it('no v2 socket that follows the run: followed false (a v1 socket that follows it counts as none)', () => inAgent(async h => {
    const { a, v2, hash } = await following(h)
    await h.say(v2, { type: 'detach', runId: a.runId })
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(0, 'Hi', 0)] })).toEqual({ followed: false })
  }))

  it("another turn's batch is a scope refusal; an ended turn's frames go nowhere", () => inAgent(async h => {
    const { a, v2, hash } = await following(h)
    expect(h.core.liveFrames(hash, { turnId: 't_other', frames: [text(0, 'Hi', 0)] })).toEqual({ refused: 'scope' })
    h.push(a.turnId, ev.checkpoint(1), ev.success())
    v2.take()
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(0, 'Hi', 2)] })).toEqual({ followed: false })
    expect(v2.take()).toEqual([])
  }))

  it("only the owner's caught-up v2 sockets get them: never another member's or an Admin's, never one still paging its replay", () => inAgent(async h => {
    const minted = minting(h)
    const a = await liveRun(h)
    for (let i = 0; i < 7; i++) h.push(a.turnId, ev.text(`p${i}`))
    const hash = await hashRunToken(minted[0]!)
    // Another member and an Admin, on v2, asking for the run: refused, as a stored frame is.
    const theirs = h.connect(other, '2').ws!
    const admins = h.connect(admin, '2').ws!
    await attach(h, theirs, a.runId)
    await attach(h, admins, a.runId)
    // The owner's v2 socket at seq 4 of 10 (bursts of 4): still paging.
    const paging = h.connect(owner, '2').ws!
    await attach(h, paging, a.runId)
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(0, 'p7', h.turn(a.turnId).runner_last_seq)] })).toEqual({ followed: false })
    expect([lives(theirs), lives(admins), lives(paging)]).toEqual([[], [], []])
    // Caught up by its re-attach: the words held so far, then the next frame reaches it, and still none of the others.
    await attach(h, paging, a.runId, 8)
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(2, '!', h.turn(a.turnId).runner_last_seq)] })).toEqual({ followed: true })
    const frame = (offset: number, t: string) => ({ type: 'live', runId: a.runId, frames: [{ kind: 'text', turnId: a.turnId, block: 0, offset, text: t }] })
    expect(lives(paging)).toEqual([frame(0, 'p7'), frame(2, '!')])
    expect([lives(theirs), lives(admins)]).toEqual([[], []])
  }, { burst: 4 }))

  it("an attempt's frames made before its first stored event is in wait for it, then go in their order", () => inAgent(async h => {
    const minted = minting(h)
    const a = ok(await h.submit('c1', 'key-livest'))
    await settle()
    // Admitted, with nothing of the attempt stored yet.
    expect(h.turn(a.turnId)).toMatchObject({ placed: 1, runner_last_seq: -1 })
    const v2 = h.connect(owner, '2').ws!
    await attach(h, v2, a.runId)
    v2.take()
    const hash = await hashRunToken(minted[0]!)
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [{ kind: 'state', state: 'thinking', after: 0 }, text(0, 'He', 0)] })).toEqual({ followed: true })
    expect(h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(2, 'llo', 0)] })).toEqual({ followed: true })
    expect(lives(v2)).toEqual([])
    h.push(a.turnId, ev.started())
    expect(v2.out.map(m => m.type)).toEqual(['live'])
    expect(lives(v2)[0]).toMatchObject({ frames: [{ kind: 'state', state: 'thinking' }, { kind: 'text', offset: 0, text: 'He' }, { kind: 'text', offset: 2, text: 'llo' }] })
  }))

  it("a requeued turn's held frames go with its attempt: the next attempt's stored events never send them", () => inAgent(async h => {
    const minted = minting(h)
    // The first attempt's placement never answers (the container dies under it); the next one is admitted.
    h.pool.placeAnswer = () => new Promise(() => {})
    const a = ok(await h.submit('c1', 'key-livrq'))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', placed: 1 })
    const v2 = h.connect(owner, '2').ws!
    await attach(h, v2, a.runId)
    v2.take()
    expect(h.core.liveFrames(await hashRunToken(minted[0]!), { turnId: a.turnId, frames: [text(0, 'stale words', 0)] })).toEqual({ followed: true })
    // The container exits before the attempt's first stored event: the turn is placed again.
    h.pool.runnerTurns.set('runner-0', [a.turnId])
    h.nextRunner.name = 'runner-1'
    h.pool.placeAnswer = { admitted: 'runner-1' }
    h.core.containerExited('runner-0', 1, true)
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ requeues: 1, runner: 'runner-1', runner_last_seq: -1 })
    h.push(a.turnId, ev.started(), ev.text('fresh'))
    expect(lives(v2)).toEqual([])
  }))

  it('a hold past its cap drops the rest: the next frame sent leaves a gap, so the browser drops the block', () => inAgent(async h => {
    const minted = minting(h)
    const a = ok(await h.submit('c1', 'key-livecap'))
    await settle()
    const v2 = h.connect(owner, '2').ws!
    await attach(h, v2, a.runId)
    v2.take()
    const hash = await hashRunToken(minted[0]!)
    const piece = 'x'.repeat(2000)
    const n = Math.ceil(LIVE_HOLD_MAX_CHARS / piece.length) + 2
    h.core.liveFrames(hash, { turnId: a.turnId, frames: Array.from({ length: n }, (_, i) => text(i * piece.length, piece, 0)) })
    h.push(a.turnId, ev.started())
    const held = lives(v2).flatMap(m => (m.type === 'live' ? m.frames : []))
    expect(held).toHaveLength(Math.floor(LIVE_HOLD_MAX_CHARS / piece.length))
    // The next frame goes at once, at its own offset: past the dropped ones (live-words.ts then drops the block).
    h.core.liveFrames(hash, { turnId: a.turnId, frames: [text(n * piece.length, 'y', 0)] })
    const sent = lives(v2).flatMap(m => (m.type === 'live' ? m.frames : []))
    expect(sent.at(-1)).toMatchObject({ offset: n * piece.length })
    expect(sent.slice(0, -1).reduce((o, f) => o + (f.kind === 'text' ? f.text.length : 0), 0)).toBeLessThan(n * piece.length)
  }))
})
