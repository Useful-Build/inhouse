// Person deletion over P3 and P4's stores (P8 C1, acceptance 3: one person's data goes and nothing else, run events and
// transcripts included). Foreign keys are on (D1 enforces them per statement). Ways it can fail, written down first:
//  1. it leaves P's chats, messages (the agent's answers too), tool calls, chat files, their Library marks, file bytes or
//     transcripts, P's person memories, the notices addressed only to P or their reads;
//  2. it touches Q's: any row or object of another person's, a team or admin notice, a brand fact P saved, an Activity
//     line, the audit log, the audit copy, a backup, a restore or an earlier deletion-log entry;
//  3. it deletes rows before objects (a re-run after an R2 failure can't find what's left), or children after parents
//     (D1 refuses the batch);
//  4. the BrandAgent part isn't through personData, its counts aren't the plan's, it runs while P has a live turn
//     (`busy`), or a BrandAgent change at the recount reads as stale data instead of busy;
//  5. a message, tool call or chat file names P in a chat P doesn't own, and the run leaves it (B2: the plan refuses);
//  6. a re-run, or a run resumed after a failure between any two steps, ends anywhere else;
//  7. the plan's counts differ from an independent count; a search still finds P's words.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { FORMER_MEMBER } from '../../../server/db/members.ts'
import { openStores } from '../../../server/db/stores.ts'
import { memoryStore, newMemoryId } from '../../../server/mcp/tools/memory/store.ts'
import { PERSON_DATA_TABLES } from '../../../server/do/brand-agent/ports.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import type { Seeded } from '../../../server/seed/seed.ts'
import { listDeletionLog, newRunId, writeLogEntry } from '../../delete/log.ts'
import { planPersonDeletion, runPersonDeletion } from '../../delete/person.ts'
import type { DeletionDeps, PersonDeletionPlan } from '../../delete/person.ts'
import { ANSWER_REMOVED } from '../../delete/questions.ts'
import { addPerson, recordingDb, snapshotAll, token, withoutLog, writesAudit } from '../../delete/test-support.ts'
import type { Snapshot } from '../../delete/test-support.ts'
import { planExport } from '../../export/export.ts'
import { planRetention } from '../../retention/retention.ts'
import { periodsFor } from '../../retention/rules.ts'
import { tables } from '../../tables/index.ts'
import { activityReader } from '../../../server/activity/read.ts'
import { FORMER, nameOf } from '../../../server/activity/render.ts'
import { addActivity, addChat, addMemory, addNotice, addQuestion, addRead, agentDouble, withoutIndexes } from './test-support.ts'

const db = env.DB
const bucket = env.FILES as R2Bucket
const T = 1_800_000_000_000
let clock = T
let wall = T + 1_000_000_000
let seeded: Seeded
const deps = (over: Partial<DeletionDeps> = {}): DeletionDeps => ({ db, bucket, at: { actorId: SYSTEM_MEMBER_ID, requestId: `req-${token()}`, nowMs: (clock += 1000) }, clock: () => ++wall, ...over })
const planOk = async (d: DeletionDeps, memberId: string): Promise<PersonDeletionPlan> => {
  const r = await planPersonDeletion(d, { memberId })
  if (!('ok' in r)) throw new Error(`plan refused: ${r.refused}`)
  return r.ok
}

beforeAll(async () => {
  seeded = await seedBrand(db, openStores(env), T)
  await bucket.put('backups/d1/b1/manifest.json', '{"tables":[]}')
  await bucket.put('restore/r1/record.json', '{}')
  await bucket.put('audit-copy/2026-11-01/1-2.jsonl', '{}\n')
  await writeLogEntry(bucket, { format: 1, runId: newRunId(), step: 0, phase: 'done', kind: 'retention', atMs: T - 1, actorId: SYSTEM_MEMBER_ID, cutoffs: [], removed: [] })
})

interface World { p: string; q: string; marker: { p: string; q: string }; pChats: string[]; pNotice: string; agent: ReturnType<typeof agentDouble> }

/** Two people, each with chats (one in the trash), memories, notices and reads; P also saved a brand fact. */
async function world(chats: number, trashed: boolean): Promise<World> {
  const p = (await addPerson(db, { role: 'member', status: 'active' }, seeded.members.admin, T)).id
  const q = (await addPerson(db, { role: 'member', status: 'active' }, seeded.members.admin, T)).id
  const marker = { p: `pz${token()}`, q: `qz${token()}` }
  const pChats: string[] = []
  for (const [who, m] of [[p, marker.p], [q, marker.q]] as const) {
    for (let i = 0; i < chats; i++) {
      const id = `c_${token()}`
      await addChat(db, bucket, { id, owner: who, lastAtMs: T, marker: m, deletedAtMs: trashed && i === 0 ? T : undefined, fileMarkedAtMs: i === 1 ? T : undefined })
      if (who === p) pChats.push(id)
    }
    await addMemory(db, { id: `mem_${token()}`, owner: who, createdBy: who, marker: m, updatedAtMs: T })
  }
  await addMemory(db, { id: `mem_${token()}`, owner: null, createdBy: p, marker: `brandfact${token()}`, updatedAtMs: T })
  const pNotice = `n_${token()}`
  await addNotice(db, { id: pNotice, audience: 'member', member: p, atMs: T })
  await addRead(db, p, pNotice, T)
  const qNotice = `n_${token()}`
  await addNotice(db, { id: qNotice, audience: 'member', member: q, person: p, atMs: T })
  const team = `n_${token()}`
  await addNotice(db, { id: team, audience: 'team', person: p, atMs: T })
  await addRead(db, p, team, T)
  await addRead(db, q, team, T)
  await addActivity(db, { id: `a_${token()}`, actor: p, subject: q, atMs: T })
  const agent = agentDouble({ [p]: { runs: 2, turns: 3, events: 9, chat_state: chats, run_tokens: 1, model_calls: 4 }, [q]: { runs: 1, turns: 1, events: 2 } })
  return { p, q, marker, pChats, pNotice, agent }
}

/** The oracle: the snapshot as it must be after P's deletion, from P's id and chats alone (a plain filter). */
function expectedAfter(before: Snapshot, w: World): Snapshot {
  const pFiles = new Set(before.d1.chat_files.filter(r => w.pChats.includes(r.chat_id as string)).map(r => r.id))
  const pNotices = new Set(before.d1.notices.filter(r => r.audience_member_id === w.p).map(r => r.id))
  const drop: Record<string, (r: Record<string, unknown>) => boolean> = {
    chats: r => r.owner_id === w.p,
    chat_messages: r => w.pChats.includes(r.chat_id as string),
    tool_calls: r => w.pChats.includes(r.chat_id as string),
    chat_files: r => w.pChats.includes(r.chat_id as string),
    library_marks: r => r.source === 'chat' && pFiles.has(r.file_id),
    memories: r => r.owner_id === w.p,
    settings: r => r.owner === w.p,
    notices: r => pNotices.has(r.id),
    notice_reads: r => r.member_id === w.p || pNotices.has(r.notice_id),
  }
  const d1 = Object.fromEntries(Object.entries(before.d1).map(([t, rows]) => [t, rows.filter(r => !(drop[t]?.(r) ?? false))]))
  const r2 = Object.fromEntries(Object.entries(before.r2).filter(([k]) => !w.pChats.some(c => k.startsWith(`files/${c}/`) || k.startsWith(`sessions/${c}/`)) && !k.startsWith(`photos/${w.p}/`)))
  return { d1, r2 }
}
/** Both snapshots without P's member row (pseudonymised in place: checked on its own) and the indexes. */
const comparable = (s: Snapshot, w: World): Snapshot => {
  const x = withoutIndexes(withoutLog(s))
  return { d1: { ...x.d1, members: x.d1.members.filter(r => r.id !== w.p) }, r2: x.r2 }
}
const search = async (word: string) => ({
  messages: (await db.prepare('SELECT rowid FROM chat_messages_fts WHERE chat_messages_fts MATCH ?').bind(word).all()).results.length,
  memories: (await db.prepare('SELECT rowid FROM memories_fts WHERE memories_fts MATCH ?').bind(word).all()).results.length,
})

describe('one person, nothing else (failures 1, 2, 7)', () => {
  test.prop([fc.integer({ min: 1, max: 3 }), fc.boolean()], { numRuns: 6 })(
    'removes P\'s chats, messages, tool calls, chat files, their library marks and objects, and P\'s transcripts; Q\'s are byte-identical; leaves every other store byte-identical, audit_log and audit-copy/ included; the plan\'s counts equal an independent count',
    async (chats, trashed) => {
      const w = await world(chats, trashed)
      const before = await snapshotAll(db, bucket)
      const rec = recordingDb(db)
      const d = deps({ db: rec.db, brandAgent: w.agent })
      const plan = await planOk(d, w.p)
      // The independent count, from the snapshot.
      const oracle = expectedAfter(before, w)
      for (const t of ['chats', 'chat_messages', 'tool_calls', 'chat_files', 'library_marks', 'memories', 'notice_reads']) {
        expect(plan.counts[t], t).toBe(before.d1[t].length - oracle.d1[t].length)
      }
      expect(plan.counts.notices).toBe(before.d1.notices.length - oracle.d1.notices.length)
      expect(plan.counts['files/']).toBe(chats)
      expect(plan.counts['sessions/']).toBe(chats)
      expect(plan.counts['BrandAgent.events']).toBe(9)
      const r = await runPersonDeletion(d, plan)
      if (!('ok' in r)) throw new Error(`run refused: ${JSON.stringify(r)}`)
      expect(r.ok.removed).toEqual(plan.counts)
      const after = await snapshotAll(db, bucket)
      expect(comparable(after, w)).toEqual(comparable(oracle, w))
      expect(after.d1.members.find(m => m.id === w.p)?.pseudonymised_at_ms).not.toBeNull()
      // The audit log: never written.
      expect(rec.sql.filter(writesAudit)).toEqual([])
      // Search: none of P's words, all of Q's.
      expect(await search(w.marker.p)).toEqual({ messages: 0, memories: 0 })
      expect(await search(w.marker.q)).toEqual({ messages: 2 * chats, memories: 1 })
      // The BrandAgent: P's rows through personData, Q's untouched.
      expect(w.agent.calls.filter(c => c.personId === w.p).map(c => c.mode)).toEqual(['count', 'count', 'delete'])
      expect(w.agent.calls.some(c => c.personId === w.q)).toBe(false)
    },
  )
})

describe('the parts (failures 1, 2, 4)', () => {
  it('removes P\'s BrandAgent rows through personData, its counts equal the plan\'s, and Q\'s rows are identical', async () => {
    const w = await world(1, false)
    const qRows = { ...w.agent.rows[w.q] }
    const plan = await planOk(deps({ brandAgent: w.agent }), w.p)
    expect(Object.keys(plan.counts).filter(k => k.startsWith('BrandAgent.')).sort()).toEqual(PERSON_DATA_TABLES.map(t => `BrandAgent.${t}`).sort())
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), plan)
    if (!('ok' in r)) throw new Error(`run refused: ${JSON.stringify(r)}`)
    for (const t of PERSON_DATA_TABLES) expect(r.ok.removed[`BrandAgent.${t}`], t).toBe(plan.counts[`BrandAgent.${t}`])
    expect(w.agent.rows[w.p]).toEqual({})
    expect(w.agent.rows[w.q]).toEqual(qRows)
  })

  it('personData\'s counts cover exactly W1 PR 6\'s final table list', async () => {
    // The real object (a fresh one): its count keys are the exported list, no more and no fewer.
    const stub = env.BRAND_AGENT.get(env.BRAND_AGENT.idFromName(`c1-${token()}`))
    const answer = await stub.personData({ personId: 'm_nobody', mode: 'count' })
    if (!('counts' in answer)) throw new Error(`personData: ${JSON.stringify(answer)}`)
    expect(Object.keys(answer.counts).sort()).toEqual([...PERSON_DATA_TABLES].sort())
  })

  it('removes P\'s person memories, the notices addressed only to P and their reads; keeps team and admin notices and brand facts P saved', async () => {
    const w = await world(1, false)
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect('ok' in r).toBe(true)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM memories WHERE owner_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(0)
    expect((await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE scope = 'brand' AND created_by = ?").bind(w.p).first<{ n: number }>())!.n).toBe(1)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM notices WHERE audience_member_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(0)
    expect((await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE person_id = ? AND audience IN ('team', 'member')").bind(w.p).first<{ n: number }>())!.n).toBe(2)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM notice_reads WHERE member_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(0)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM notice_reads WHERE member_id = ?').bind(w.q).first<{ n: number }>())!.n).toBe(1)
  })

  it("deletes the actions P asked for, clears the change P asked for on Q's action and keeps Q's own", async () => {
    const w = await world(1, false)
    const card = async (askedBy: string, noteBy: string) => {
      const id = `ac_${token()}`
      await db.prepare(`INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, approver_kind, chat_id, account_id, account_gen, operation,
          policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms, final_at_ms, change_note, change_note_by)
        VALUES (?, 2, 'denied', 'exact', 'chat', 'tool', ?, 'role:admin', 'admins', 'c_x', 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', ?, 1, 1, '{}', ?, ?, ?, ?, 'my own words', ?)`)
        .bind(id, askedBy, id, T, T, T, T, noteBy).run()
      return id
    }
    const [asked, noted, other] = [await card(w.p, w.q), await card(w.q, w.p), await card(w.q, w.q)]
    const d = deps({ brandAgent: w.agent })
    const plan = await planOk(d, w.p)
    expect(plan.counts.outbox_actions).toBe(2)
    const r = await runPersonDeletion(d, plan)
    expect('ok' in r && r.ok.removed.outbox_actions).toBe(2)
    const row = (id: string) => db.prepare('SELECT state, change_note, change_note_by FROM outbox_actions WHERE id = ?').bind(id).first()
    expect(await row(asked)).toBeNull()
    expect(await row(noted)).toEqual({ state: 'denied', change_note: null, change_note_by: null })
    expect(await row(other)).toEqual({ state: 'denied', change_note: 'my own words', change_note_by: w.q })
    expect((await planOk(deps({ brandAgent: w.agent }), w.p)).counts.outbox_actions).toBe(0)
  })

  it('deletes the questions asked of P, replaces P\'s own-words answer on one asked of every admin and keeps an option answer, and leaves Q\'s answers', async () => {
    const w = await world(0, false)
    const asked = await addQuestion(db, { askedOf: w.p, atMs: T })
    const own = await addQuestion(db, { askedOf: 'admins', answeredBy: w.p, answer: 'my own typed words', atMs: T })
    const option = await addQuestion(db, { askedOf: 'admins', answeredBy: w.p, answer: 'B', atMs: T })
    const other = await addQuestion(db, { askedOf: 'admins', answeredBy: w.q, answer: 'q own typed words', atMs: T })
    const d = deps({ brandAgent: w.agent })
    const plan = await planOk(d, w.p)
    expect(plan.counts.questions).toBe(2)
    const r = await runPersonDeletion(d, plan)
    expect('ok' in r && r.ok.removed.questions).toBe(2)
    const row = (id: string) => db.prepare('SELECT state, answer, answered_by FROM questions WHERE id = ?').bind(id).first()
    expect(await row(asked)).toBeNull()
    expect(await row(own)).toEqual({ state: 'answered', answer: ANSWER_REMOVED, answered_by: w.p })
    expect(await row(option)).toEqual({ state: 'answered', answer: 'B', answered_by: w.p })
    expect(await row(other)).toEqual({ state: 'answered', answer: 'q own typed words', answered_by: w.q })
    // A re-run finds nothing more to do.
    expect((await planOk(deps({ brandAgent: w.agent }), w.p)).counts.questions).toBe(0)
  })

  it("replaces each answer P typed on a card of several questions asked of every admin, the first one in `answer` too, and keeps the options", async () => {
    const w = await world(0, false)
    const second = await addQuestion(db, { askedOf: 'admins', answeredBy: w.p, answer: 'A', card: ['A', 'call me on 555 0100', 'B'], atMs: T })
    const first = await addQuestion(db, { askedOf: 'admins', answeredBy: w.p, answer: 'my words', card: ['my words', 'B', 'A'], atMs: T })
    const options = await addQuestion(db, { askedOf: 'admins', answeredBy: w.p, answer: 'B', card: ['B', 'A', 'A'], atMs: T })
    const plan = await planOk(deps({ brandAgent: w.agent }), w.p)
    expect(plan.counts.questions).toBe(2)
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), plan)
    expect('ok' in r && r.ok.removed.questions).toBe(2)
    const row = async (id: string) => {
      const x = (await db.prepare('SELECT answer, answers_json FROM questions WHERE id = ?').bind(id).first<{ answer: string; answers_json: string }>())!
      return { answer: x.answer, answers: JSON.parse(x.answers_json) as string[] }
    }
    expect(await row(second)).toEqual({ answer: 'A', answers: ['A', ANSWER_REMOVED, 'B'] })
    expect(await row(first)).toEqual({ answer: ANSWER_REMOVED, answers: [ANSWER_REMOVED, 'B', 'A'] })
    expect(await row(options)).toEqual({ answer: 'B', answers: ['B', 'A', 'A'] })
    expect((await planOk(deps({ brandAgent: w.agent }), w.p)).counts.questions).toBe(0)
  })

  it('keeps a personal connection\'s owner id through P\'s deletion, and Q\'s connection as it was', async () => {
    const w = await world(0, false)
    const connection = db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
      VALUES (?, ?, 'Desk', 'Tickets', 'https', 'key', 'live', 0, 1, 0, 1, 1, ?, 'req', ?, 1)`)
    const slug = `own${token()}`
    await db.batch([connection.bind(`mcp:${slug}-p`, `${slug}-p`, T, w.p), connection.bind(`mcp:${slug}-q`, `${slug}-q`, T, w.q)])
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect('ok' in r).toBe(true)
    const owners = (await db.prepare('SELECT account_id, owner FROM tool_connections WHERE slug LIKE ? ORDER BY account_id').bind(`${slug}%`).all()).results
    expect(owners).toEqual([{ account_id: `mcp:${slug}-p`, owner: w.p }, { account_id: `mcp:${slug}-q`, owner: w.q }])
  })

  it("deletes request text and the person's private skills, clears team skill links, and preserves Today set-asides and memory decisions", async () => {
    const w = await world(0, false)
    const request = db.prepare("INSERT INTO team_requests (id, kind, text, requested_by, status, created_at_ms, updated_at_ms) VALUES (?, 'job', ?, ?, 'open', ?, ?)")
    const skill = db.prepare("INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, visibility) VALUES (?, ?, 'Invented skill', 'Count stock', ?, ?, ?, ?, ?)")
    await db.batch([
      request.bind('tr_delete_p', 'Restock example', w.p, T, T),
      request.bind('tr_keep_q', 'Invoice example', w.q, T, T),
      skill.bind('bs_made', 'made-example', w.p, T, w.q, T, 'team'),
      skill.bind('bs_edited', 'edited-example', w.q, T, w.p, T, 'team'),
      // A private skill is its maker's alone, so it goes with them; another person's private one stays.
      skill.bind('bs_private_p', 'private-p-example', w.p, T, w.p, T, 'private'),
      skill.bind('bs_private_q', 'private-q-example', w.q, T, w.q, T, 'private'),
      db.prepare("INSERT INTO today_aside (item_id, reason, by, at_ms) VALUES ('p_deletion_example', 'dismissed', ?, ?)").bind(w.p, T),
    ])
    const memoryId = newMemoryId()
    await addMemory(db, { id: memoryId, owner: null, createdBy: w.q, marker: 'Keep example', status: 'waiting', updatedAtMs: T })
    expect(await memoryStore({ db }).setBrandApproved({ id: memoryId, approved: true, ifRev: 1 }, {
      actorId: w.p, requestId: `req-${token()}`, nowMs: T,
    })).toHaveProperty('ok')
    const d = deps({ brandAgent: w.agent })
    const plan = await planOk(d, w.p)
    expect(plan.counts.team_requests).toBe(1)
    expect(await runPersonDeletion(d, plan)).toHaveProperty('ok')
    expect(await db.prepare("SELECT text FROM team_requests WHERE id = 'tr_delete_p'").first()).toBeNull()
    expect(await db.prepare("SELECT text FROM team_requests WHERE id = 'tr_keep_q'").first()).toEqual({ text: 'Invoice example' })
    const skills = await db.prepare("SELECT id, body, created_by, updated_by FROM brand_skills WHERE id IN ('bs_made', 'bs_edited', 'bs_private_p', 'bs_private_q') ORDER BY id").all()
    expect(skills.results).toEqual([
      { id: 'bs_edited', body: 'Count stock', created_by: w.q, updated_by: null },
      { id: 'bs_made', body: 'Count stock', created_by: null, updated_by: w.q },
      { id: 'bs_private_q', body: 'Count stock', created_by: w.q, updated_by: w.q },
    ])
    expect(await db.prepare("SELECT by FROM today_aside WHERE item_id = 'p_deletion_example'").first()).toEqual({ by: w.p })
    expect(await db.prepare('SELECT status FROM memories WHERE id = ?').bind(memoryId).first()).toEqual({ status: 'active' })
    expect(await db.prepare("SELECT actor_id FROM audit_log WHERE action = 'memory.approved' AND target_id = ?").bind(memoryId).first()).toEqual({ actor_id: w.p })
    expect(await db.prepare('SELECT name FROM members WHERE id = ?').bind(w.p).first()).toEqual({ name: FORMER_MEMBER })
  })

  it('keeps P5 brand configuration and send deduplication with pseudonymous attribution', async () => {
    const w = await world(1, false)
    const account = `slack:${token()}`
    const liveAccount = `shopify:${token()}`
    const channel = `C${token()}`
    const notice = `n_${token()}`
    await db.batch([
      db.prepare("INSERT INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_by, disconnected_by) VALUES (?, 'slack', 'disconnected', ?, ?, ?)").bind(account, T, w.p, w.p),
      db.prepare("INSERT INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_by, connected_at_ms) VALUES (?, 'shopify', 'connected', ?, ?, ?)").bind(liveAccount, T, w.p, T),
      db.prepare('INSERT INTO notify_channels (channel_id, name, added_by, added_at_ms, removed_by, removed_at_ms) VALUES (?, ?, ?, ?, ?, ?)').bind(channel, channel, w.p, T, w.p, T),
      db.prepare("INSERT INTO notify_sends (id, source, run_id, actor_id, kind, target, day, notice_sha256, outcome, at_ms) VALUES (?, 'agent', ?, ?, 'bell', ?, '2026-11-24', 'invented', 'posted', ?)").bind(notice, notice, w.p, w.p, T),
      db.prepare("INSERT INTO notify_sends (id, source, system_key, notice_kind, actor_id, kind, target, day, notice_sha256, outcome, at_ms) VALUES (?, 'routines', ?, 'routine_failed', ?, 'bell', ?, '2026-11-24', 'invented', 'posted', ?)").bind(`${notice}_system`, notice, w.p, w.p, T),
    ])
    const sends = () => db.prepare('SELECT * FROM notify_sends WHERE id IN (?, ?) ORDER BY id').bind(notice, `${notice}_system`).all()
    const before = (await sends()).results
    expect(before).toHaveLength(2)
    const d = deps({ brandAgent: w.agent })
    expect(await runPersonDeletion(d, await planOk(d, w.p))).toHaveProperty('ok')
    expect(await db.prepare('SELECT connected_by, disconnected_by FROM connector_accounts WHERE account_id = ?').bind(account).first()).toEqual({ connected_by: w.p, disconnected_by: w.p })
    expect(await db.prepare('SELECT last_state, connected_by, disconnected_by FROM connector_accounts WHERE account_id = ?').bind(liveAccount).first())
      .toEqual({ last_state: 'connected', connected_by: w.p, disconnected_by: null })
    expect(await db.prepare('SELECT added_by, removed_by FROM notify_channels WHERE channel_id = ?').bind(channel).first()).toEqual({ added_by: w.p, removed_by: w.p })
    expect((await sends()).results).toEqual(before)
    expect(await db.prepare('SELECT name FROM members WHERE id = ?').bind(w.p).first()).toEqual({ name: FORMER_MEMBER })
  })

  it('after the run Activity lines and notices that name P by id keep the id, and the id\'s member row is pseudonymised (A former member)', async () => {
    const w = await world(1, false)
    await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect((await db.prepare('SELECT COUNT(*) AS n FROM activity_lines WHERE actor_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(1)
    const row = await db.prepare('SELECT name, pseudonymised_at_ms FROM members WHERE id = ?').bind(w.p).first<{ name: string | null; pseudonymised_at_ms: number | null }>()
    expect(row?.pseudonymised_at_ms).not.toBeNull()
    expect(row?.name).toBe(FORMER_MEMBER)
    // The read path itself (route 59's reader and its renderer): P's id renders as "A former member", Q's keeps a name.
    const page = await activityReader({ db }).page({ limit: 500, before: null })
    expect(page.rows.some(r => r.actor_id === w.p)).toBe(true)
    expect(nameOf(w.p, page.names)).toBe(FORMER)
    expect(nameOf(w.q, page.names)).not.toBe(FORMER)
  })

  it('runs against the real BrandAgent object: its personData counts and deletes P\'s rows (none here) through the same seam', async () => {
    const w = await world(1, false)
    const stub = env.BRAND_AGENT.get(env.BRAND_AGENT.idFromName(`pd-${token()}`))
    const plan = await planOk(deps({ brandAgent: stub }), w.p)
    expect(Object.keys(plan.counts).filter(k => k.startsWith('BrandAgent.')).sort()).toEqual(PERSON_DATA_TABLES.map(t => `BrandAgent.${t}`).sort())
    const r = await runPersonDeletion(deps({ brandAgent: stub }), plan)
    if (!('ok' in r)) throw new Error(`run refused: ${JSON.stringify(r)}`)
    expect(r.ok.removed).toEqual(plan.counts)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chats WHERE owner_id = ?').bind(w.p).first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('planPersonDeletion, planRetention and planExport succeed over the whole merged registry: every entry has a rule or is derived', async () => {
    const w = await world(1, false)
    await expect(planPersonDeletion(deps({ brandAgent: w.agent }), { memberId: w.p })).resolves.toMatchObject({ ok: expect.anything() })
    await expect(planExport(deps(), { kind: 'person', memberId: w.p })).resolves.toMatchObject({ ok: expect.anything() })
    // Retention plans every store; its in-object BrandAgent part needs the object's storage, which only the handler has.
    await expect(planRetention({ db, bucket, at: { actorId: SYSTEM_MEMBER_ID, requestId: 'r', nowMs: T }, registry: tables.filter(e => e.name !== 'BrandAgent') }, { periods: periodsFor(tables.filter(e => e.name !== 'BrandAgent')) })).resolves.toBeDefined()
  })
})

describe('what it refuses (failures 4 and 5)', () => {
  it('refuses outside_chats when a message, tool call or chat file names P in a chat P doesn\'t own, and changes nothing', async () => {
    const w = await world(1, false)
    const qChat = `c_${token()}`
    await addChat(db, bucket, { id: qChat, owner: w.q, lastAtMs: T, marker: 'shared' })
    await db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, ?, 'input', '/in.txt', 'in.txt', 'text/plain', 1, 'ab', ?, 'saved', ?, ?)").bind(`f_in_${token()}`, qChat, `files/${qChat}/in`, w.p, T).run()
    const before = await snapshotAll(db, bucket)
    expect(await planPersonDeletion(deps({ brandAgent: w.agent }), { memberId: w.p })).toEqual({ refused: 'outside_chats' })
    expect(await snapshotAll(db, bucket)).toEqual(before)
  })

  it('refuses outside_chats for a message P authored, or a tool call P made, in a chat P doesn\'t own', async () => {
    for (const plant of ['message', 'tool call'] as const) {
      const w = await world(1, false)
      const qChat = `c_${token()}`
      await addChat(db, bucket, { id: qChat, owner: w.q, lastAtMs: T, marker: 'shared2' })
      if (plant === 'message') await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, 'r', 't', 9, 'user', ?, 'x', ?)").bind(`${qChat}.p`, qChat, w.p, T).run()
      else await db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 9, ?, ?, 'pre', 'x', 'allow', 1, 'ab', ?)").bind(`t_p_${token()}`, qChat, w.p, T).run()
      expect(await planPersonDeletion(deps({ brandAgent: w.agent }), { memberId: w.p }), plant).toEqual({ refused: 'outside_chats' })
    }
  })

  it('a BrandAgent count difference at the recount refuses with busy and changes nothing; a D1 or R2 difference refuses with plan_stale and changes nothing', async () => {
    const w = await world(1, false)
    const plan = await planOk(deps({ brandAgent: w.agent }), w.p)
    // A run token pruned between plan and run (shapes.md personData r4): busy, then a new plan runs.
    w.agent.rows[w.p] = { ...w.agent.rows[w.p], run_tokens: 0 }
    const before = await snapshotAll(db, bucket)
    expect(await runPersonDeletion(deps({ brandAgent: w.agent }), plan)).toEqual({ refused: 'busy' })
    expect(await snapshotAll(db, bucket)).toEqual(before)
    const fresh = await planOk(deps({ brandAgent: w.agent }), w.p)
    // An R2 object lands in one of P's chats: plan_stale.
    await bucket.put(`files/${w.pChats[0]}/late`, 'late')
    const stale = await snapshotAll(db, bucket)
    expect(await runPersonDeletion(deps({ brandAgent: w.agent }), fresh)).toMatchObject({ refused: 'plan_stale' })
    expect(await snapshotAll(db, bucket)).toEqual(stale)
    expect('ok' in (await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p)))).toBe(true)
  })

  it('when personData\'s delete answers busy the run writes a refused entry with reason busy and changes no D1 row or R2 object besides the pseudonymised member; a re-run after P\'s turns end finishes', async () => {
    const w = await world(1, false)
    w.agent.busy.add(w.p)
    const before = await snapshotAll(db, bucket)
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect(r).toEqual({ refused: 'busy' })
    const after = await snapshotAll(db, bucket)
    expect(comparable(after, w)).toEqual(comparable(before, w))
    const mine = (await listDeletionLog(bucket)).filter(e => e.entry.memberId === w.p).map(e => [e.entry.phase, e.entry.reason])
    // Not `refused`: the member row is pseudonymised already, so R's replay repeats the run (#346 review M4).
    expect(mine).toEqual([['start', undefined], ['stopped_after_pseudonymise', 'busy']])
    w.agent.busy.delete(w.p)
    const again = await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect('ok' in again).toBe(true)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM chats WHERE owner_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(0)
  })
})

describe('order and re-runs (failures 3 and 6)', () => {
  it('deletes objects before rows, and a re-run after an R2 failure finds and removes what was left', async () => {
    const w = await world(2, false)
    const failing = { ...bucket, list: bucket.list.bind(bucket), get: bucket.get.bind(bucket), head: bucket.head.bind(bucket), put: bucket.put.bind(bucket), delete: async () => { throw new Error('R2 delete failed (test)') } } as unknown as R2Bucket
    await expect(runPersonDeletion(deps({ bucket: failing, brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))).rejects.toThrow(/R2 delete failed/)
    // The chats are still in D1, so a re-run lists their prefixes again.
    expect((await db.prepare('SELECT COUNT(*) AS n FROM chats WHERE owner_id = ?').bind(w.p).first<{ n: number }>())!.n).toBe(2)
    const r = await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    expect('ok' in r).toBe(true)
    expect(Object.keys((await snapshotAll(db, bucket)).r2).filter(k => w.pChats.some(c => k.includes(c)))).toEqual([])
  })

  for (const step of ['start', 'pseudonymise', 'agent', 'cascade-objects', 'rows', 'objects'] as const) {
    it(`a second run, or a run resumed after a failure injected after ${step}, ends in the same state`, async () => {
      const w = await world(1, false)
      const before = await snapshotAll(db, bucket)
      await expect(runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p), { afterStep: async s => { if (s === step) throw new Error(`stop after ${step} (test)`) } })).rejects.toThrow(/stop after/)
      expect('ok' in (await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p)))).toBe(true)
      const settled = await snapshotAll(db, bucket)
      expect(comparable(settled, w)).toEqual(comparable(expectedAfter(before, w), w))
      // A third run changes nothing more.
      expect('ok' in (await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p)))).toBe(true)
      expect(withoutLog(await snapshotAll(db, bucket))).toEqual(withoutLog(settled))
    })
  }

  it('never touches backups/, restore/, audit-copy/ or earlier deletion-log entries', async () => {
    const w = await world(1, false)
    const kept = (s: Snapshot) => Object.fromEntries(Object.entries(s.r2).filter(([k]) => /^(backups|restore|audit-copy)\//.test(k)))
    const logBefore = (await listDeletionLog(bucket)).map(e => e.key)
    const before = await snapshotAll(db, bucket)
    await runPersonDeletion(deps({ brandAgent: w.agent }), await planOk(deps({ brandAgent: w.agent }), w.p))
    const after = await snapshotAll(db, bucket)
    expect(kept(after)).toEqual(kept(before))
    for (const k of logBefore) expect(after.r2[k]).toEqual(before.r2[k])
  })
})
