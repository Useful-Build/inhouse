// "Export everything" for the caller (route 95's scope, P8a D). Ways it can fail, written down first:
//  1. an exported store has no policy (a new store would be exported whole, or not at all, without anyone deciding),
//     or a policy names a store that isn't exported, or doesn't fit its kind;
//  2. a person's export holds another person's personal memories, personal settings, photo or chats (their messages,
//     tool calls, files and file bytes);
//  3. (retired: one actor signs in, so every export is a person's);
//  4. `members` holds a sign-in subject, a retired team row or a service row, or a field the Members page (route 3,
//     `memberRecord`) doesn't show;
//  5. the caller's own data or the brand's shared data is missing;
//  6. the header doesn't say how much of each store the caller got;
//  7. (Stage 2 A1) an Admin's export misses a member's private skill (routes 79, 84);
//  8. (one door) an Admin's export holds the id of another person's chat, or of a run or turn in it, or of a routine's run
//     chat (in usage turns, facts, routines, cards, questions or a send's audit line), or misses their own;
//  9. (one door) an Admin's export holds a routine run's ids (a slot's chat, run and turn, an Activity line's trace, a
//     Today item's run) that route 33 wouldn't show them: another person's routine's; or misses their own or a system
//     routine's; or holds such a run's summary or quiet mark.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { memberRecord } from '../../server/db/members.ts'
import type { MemberRow } from '../../server/db/members.ts'
import { chatFilesPrefix } from '../../server/db/r2-keys.ts'
import { openStores } from '../../server/db/stores.ts'
import { person } from '../../server/db/test-support.ts'
import { recordActivity } from '../../server/activity/store.ts'
import { insertRoutine, insertSlot, routine } from '../../server/routines/test-kit.ts'
import { seedBrand } from '../../server/seed/seed.ts'
import type { Seeded } from '../../server/seed/seed.ts'
import { retiredKindRow } from '../../server/testing/retired-kind.ts'
import { addPhoto, addSetting, readLines, token } from '../delete/test-support.ts'
import { tables } from '../tables/index.ts'
import { BRAND_FOR_CALLER, P5_EXPORT_EXCLUSIONS } from './brand-for-caller.ts'
import type { ExportCaller } from './brand-for-caller.ts'
import { planExport, runExport } from './export.ts'

const db = env.DB
const bucket = env.FILES as R2Bucket
const BASE = 1_800_000_000_000
const RETIRED_EMAIL = 'retired-team@example.test'
const d = () => ({ db, bucket, at: { actorId: 'm_system', requestId: `req-${token()}`, nowMs: BASE } })
let seeded: Seeded

/** One person's private things, each marked with a text no one else's holds. */
interface Private { chat: string; memory: string; setting: string; photo: string; fileKey: string; mark: string }
const own: Record<string, Private> = {}

async function addPrivate(memberId: string): Promise<Private> {
  const mark = `PRIVATE${token()}`
  const chat = `c_${token()}`
  const turn = `t_${token()}`
  const fileKey = `${chatFilesPrefix(chat)}f_${token()}`
  await db.batch([
    db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?)').bind(chat, memberId, `${mark} chat`, BASE, BASE),
    db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, 'r_1', ?, 0, 'user', ?, ?, ?)").bind(`msg_${token()}`, chat, turn, memberId, `${mark} message`, BASE),
    db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, ?, ?, 'pre', 'Read', 'allow', 1, ?, ?)").bind(turn, chat, memberId, mark, BASE),
    db.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, ?, 'input', 'a.txt', ?, 'text/plain', 1, 'x', ?, 'saved', ?, ?)").bind(`f_${token()}`, chat, `${mark}.txt`, fileKey, memberId, BASE),
    db.prepare("INSERT INTO memories (id, scope, owner_id, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, 'person', ?, ?, 'active', ?, ?, ?)").bind(`mem_${token()}`, memberId, `${mark} memory`, memberId, BASE, BASE),
  ])
  await bucket.put(fileKey, `${mark} file`, { httpMetadata: { contentType: 'text/plain' } })
  await addSetting(db, memberId, `${mark} setting`, memberId, BASE)
  const photo = await addPhoto(db, bucket, memberId)
  return { chat, memory: `${mark} memory`, setting: `${mark} setting`, photo: photo.key, fileKey, mark }
}

const BRAND_FACT = `BRANDFACT${token()}`
const WAITING_FACT = `WAITINGFACT${token()}`
const FORGOTTEN_FACT = `FORGOTTENFACT${token()}`
const REQUEST = `REQUEST${token()}`
const PRIVATE_SKILL = `PRIVATESKILL${token()}`
const TEAM_SKILL = `TEAMSKILL${token()}`

beforeAll(async () => {
  seeded = await seedBrand(db, openStores(env), BASE)
  await retiredKindRow(db, { subject: 'retired-team-sub', email: RETIRED_EMAIL, nowMs: BASE })
  for (const id of [seeded.members.admin, seeded.members.dana, seeded.members.leo]) own[id] = await addPrivate(id)
  const fact = (text: string, status: string) => db.prepare("INSERT INTO memories (id, scope, owner_id, text, status, created_by, created_at_ms, updated_at_ms) VALUES (?, 'brand', NULL, ?, ?, ?, ?, ?)")
    .bind(`mem_${token()}`, text, status, seeded.members.dana, BASE, BASE)
  await db.batch([
    fact(BRAND_FACT, 'active'), fact(WAITING_FACT, 'waiting'), fact(FORGOTTEN_FACT, 'forgotten'),
    db.prepare("INSERT INTO team_requests (id, kind, text, requested_by, status, created_at_ms, updated_at_ms) VALUES (?, 'tool', ?, ?, 'open', ?, ?)").bind(`tr_${token()}`, REQUEST, seeded.members.dana, BASE, BASE),
    ...([[PRIVATE_SKILL, 'private'], [TEAM_SKILL, 'team']] as const).map(([body, visibility]) => db.prepare(
      "INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, visibility) VALUES (?, ?, 'Invented skill', ?, ?, ?, ?, ?, ?)",
    ).bind(`bs_${token()}`, `skill-${token().toLowerCase()}`, body, seeded.members.dana, BASE, seeded.members.dana, BASE, visibility)),
  ])
  await addSetting(db, 'brand', 'BRANDSETTING', seeded.members.admin, BASE)
})

async function exportFor(caller: ExportCaller) {
  const planned = await planExport(d(), { kind: 'brandForCaller', caller })
  if (!('ok' in planned)) throw new Error(`refused: ${planned.refused}`)
  const { text, lines } = await readLines(runExport(d(), planned.ok))
  const rows = (store: string) => lines.filter(l => l.store === store && 'row' in l).map(l => l.row as Record<string, unknown>)
  const keys = (store: string) => lines.filter(l => l.store === store && 'key' in l).map(l => l.key as string)
  return { plan: planned.ok, text, lines, rows, keys }
}

describe('every exported store declares how (failure 1)', () => {
  it('has exactly one policy per export: true store, fitting its kind', () => {
    const exported = tables.filter(t => t.export)
    expect(Object.keys(BRAND_FOR_CALLER).sort()).toEqual(exported.map(t => t.name).sort())
    for (const t of exported) {
      const p = BRAND_FOR_CALLER[t.name]
      if (t.kind === 'd1') expect(['whole', 'rows'], t.name).toContain(p.kind)
      else expect(['whole', 'own_objects', 'own_chat_files'], t.name).toContain(p.kind)
      if (p.kind === 'own_objects') expect(t.personKeys.some(k => k.includes('<memberId>')), t.name).toBe(true)
      if (p.kind === 'own_chat_files') expect(t.name).toBe('files/')
      expect(p.why.length, t.name).toBeGreaterThan(0)
    }
  })

  it('keeps connector credentials and the notice ledger out of every export', () => {
    for (const [name, why] of Object.entries(P5_EXPORT_EXCLUSIONS)) {
      expect(tables.find(t => t.name === name), why).toMatchObject({ export: false })
      expect(BRAND_FOR_CALLER).not.toHaveProperty(name)
    }
  })

  it('exports shared P5 configuration with only safe fields', async () => {
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_by, connected_at_ms, req_id) VALUES ('slack:workspace', 'slack', 'connected', ?, ?, ?, 'connector-request-marker')").bind(BASE, seeded.members.dana, BASE),
      db.prepare("INSERT OR REPLACE INTO notify_channels (channel_id, name, summary, added_by, added_at_ms, req_id) VALUES ('CEXPORT1', 'ops-example', 1, ?, ?, 'channel-request-marker')").bind(seeded.members.dana, BASE),
      db.prepare("INSERT OR REPLACE INTO notify_channels (channel_id, name, added_by, added_at_ms, removed_at_ms) VALUES ('CEXPORT2', 'removed-example', ?, ?, ?)").bind(seeded.members.dana, BASE, BASE),
      db.prepare('INSERT OR REPLACE INTO notify_channel_list (id, rev, updated_at_ms) VALUES (1, 2, ?)').bind(BASE),
    ])
    const { rows, lines, text } = await exportFor({ kind: 'person', memberId: seeded.members.admin })
    expect(rows('connector_accounts').find(r => r.account_id === 'slack:workspace')).toEqual({
      account_id: 'slack:workspace', connector: 'slack', last_state: 'connected', last_state_at_ms: BASE, connected_at_ms: BASE, disconnected_at_ms: null,
    })
    expect(rows('notify_channels').find(r => r.channel_id === 'CEXPORT1')).toEqual({ channel_id: 'CEXPORT1', name: 'ops-example', alerts: 0, summary: 1 })
    expect(rows('notify_channels').some(r => r.channel_id === 'CEXPORT2')).toBe(false)
    expect(rows('notify_channel_list')).toEqual([{ rev: 2, updated_at_ms: BASE }])
    expect(lines.some(l => l.store === 'SignIn' || l.store === 'notify_sends')).toBe(false)
    expect(text).not.toContain('request-marker')
  })

  // A connection's copy goes to the caller with its facts and text, never the internal request id.
  it('exports the tools connected by address without the request id', async () => {
    await db.prepare(`INSERT OR REPLACE INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
      VALUES ('mcp:exportdesk', 'exportdesk', 'Desk', 'Tickets', 'https', 'key', 'live', 0, 1, 0, 2, 3, ?, 'connection-request-marker', ?, 1)`).bind(BASE, seeded.members.admin).run()
    const { rows, text } = await exportFor({ kind: 'person', memberId: seeded.members.admin })
    expect(rows('tool_connections').find(r => r.account_id === 'mcp:exportdesk')).toEqual({
      account_id: 'mcp:exportdesk', slug: 'exportdesk', name: 'Desk', about: 'Tickets', transport: 'https', path: 'key', connector: null, state: 'live',
      trusted: 0, admin_may_sign_in: 1, paused: 0, generation: 2, policy_rev: 3, removed: null, removed_at_ms: null,
    })
    expect(text).not.toContain('request-marker')
    // The owner is the hub's member id for a personal connection: the row goes out without it.
    expect(rows('tool_connections').find(r => r.account_id === 'mcp:exportdesk')).not.toHaveProperty('owner')
  })

  it('exports the brand\'s connections and the caller\'s own with their tools, never another person\'s or one of unknown owner', async () => {
    const me = seeded.members.admin
    const connection = db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
      VALUES (?, ?, 'Desk', 'Tickets', 'https', 'key', 'live', 0, 1, 0, 1, 1, ?, 'req', ?, ?)`)
    const tool = db.prepare("INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, generation, synced_at_ms) VALUES (?, ?, ?, ?, 'read', 1, ?)")
    const add = (slug: string, owner: string | null, known: 0 | 1) => [
      connection.bind(`mcp:${slug}`, slug, BASE, owner, known),
      tool.bind(`mcp:${slug}`, `TOOL_${slug}`, `${slug}__tool`, 'a'.repeat(64), BASE),
    ]
    await db.batch([...add('teamdesk', null, 1), ...add('mydesk', me, 1), ...add('theirdesk', seeded.members.dana, 1), ...add('unknowndesk', null, 0)])

    const { rows, text, plan } = await exportFor({ kind: 'person', memberId: me })
    const slugs = ['mydesk', 'teamdesk']
    const seededHere = ['mydesk', 'teamdesk', 'theirdesk', 'unknowndesk']
    expect(rows('tool_connections').map(r => String(r.slug)).filter(s => seededHere.includes(s)).sort()).toEqual(slugs)
    expect(rows('tool_connection_tools').map(r => r.name).sort()).toEqual(slugs.map(s => `TOOL_${s}`))
    for (const slug of ['theirdesk', 'unknowndesk']) expect(text, slug).not.toContain(slug)
    for (const store of ['tool_connections', 'tool_connection_tools']) expect(plan.counts[store], store).toBe(rows(store).length)
  })

  it('refuses to plan an exported store that has no policy, by name', async () => {
    const extra = { kind: 'd1' as const, name: 'later_table', retention: 'config' as const, personKeys: [], export: true }
    await expect(planExport({ ...d(), registry: [...tables, extra] }, { kind: 'brandForCaller', caller: { kind: 'person', memberId: seeded.members.admin } }))
      .rejects.toThrow(/later_table has no brandForCaller policy/)
  })
})

describe('an Admin\'s export (failures 2, 4, 5 and 6)', () => {
  it('holds the brand\'s shared data and the Admin\'s own, and no other person\'s personal rows', async () => {
    const me = seeded.members.admin
    const x = await exportFor({ kind: 'person', memberId: me })
    const mine = own[me]
    const myChats = x.rows('chats').map(r => r.id)
    // 5: their own things are there.
    expect(myChats).toEqual([mine.chat])
    for (const store of ['chat_messages', 'tool_calls', 'chat_files']) expect(x.rows(store).map(r => r.chat_id), store).toEqual([mine.chat])
    expect(x.keys('files/')).toEqual([mine.fileKey])
    expect(x.keys('photos/')).toEqual([mine.photo])
    expect(x.rows('memories').map(r => r.text)).toEqual(expect.arrayContaining([mine.memory, BRAND_FACT, WAITING_FACT]))
    expect(x.rows('settings').map(r => JSON.parse(r.value_json as string))).toEqual(expect.arrayContaining([mine.setting, 'BRANDSETTING']))
    expect(x.rows('team_requests').find(r => r.text === REQUEST)).toMatchObject({ requested_by: seeded.members.dana })
    // 7: every skill, a member's private one included, as routes 79 and 84 show an Admin.
    expect(x.rows('brand_skills').map(r => r.body)).toEqual(expect.arrayContaining([PRIVATE_SKILL, TEAM_SKILL]))
    // 2: never another person's.
    expect(x.rows('memories').every(r => r.scope === 'brand' || r.owner_id === me)).toBe(true)
    expect(x.rows('memories').some(r => r.status === 'forgotten')).toBe(false)
    expect(x.rows('settings').every(r => r.owner === 'brand' || r.owner === me)).toBe(true)
    for (const [id, theirs] of Object.entries(own)) if (id !== me) expect(x.text.includes(theirs.mark), id).toBe(false)
    // 4: members as route 3 shows them.
    const people = (await db.prepare("SELECT * FROM members WHERE kind = 'person' ORDER BY id").all<MemberRow>()).results
    expect(x.rows('members')).toEqual(people.map(memberRecord))
    expect(x.rows('members').some(r => 'subject' in r)).toBe(false)
    // No one's sign-in subject; no retired team row or service row, so no retired row's email.
    const subjects = (await db.prepare('SELECT subject FROM members WHERE subject IS NOT NULL').all<{ subject: string }>()).results
    expect(subjects.length).toBeGreaterThan(0)
    for (const s of subjects) expect(x.text.includes(`"${s.subject}"`), s.subject).toBe(false)
    expect(await db.prepare('SELECT kind FROM members WHERE email_norm = ?').bind(RETIRED_EMAIL).first('kind')).toBe('inhouse')
    expect(x.text.includes(RETIRED_EMAIL)).toBe(false)
    // 6: the header marks each store.
    const marks = Object.fromEntries((x.lines[0].stores as { name: string; included: string }[]).map(s => [s.name, s.included]))
    expect(x.lines[0]).toMatchObject({ format: 1, kind: 'brandForCaller', memberId: me })
    expect(marks).toMatchObject({
      audit_log: 'part', chats: 'part', 'photos/': 'part', members: 'part', routine_slots: 'part', activity_lines: 'part', today_items: 'part', today_fixes: 'part',
      'backups/': 'none', BrandAgent: 'none',
    })
    expect(x.lines.at(-1)).toEqual({ end: true, counts: x.plan.counts })
  })
})

// One door: an Admin's export carries the brand's facts (who spent what, which cards, which questions, which routines)
// but never the id of a chat that isn't theirs, nor of a run or turn in one (an Admin can't open those, so an id is
// only a lead to another person's words). A second Admin's rows prove the role buys nothing.
describe('an Admin\'s export holds no other person\'s chat, run or turn ids (one door, failure 8)', () => {
  it('cuts them from another Admin\'s usage turns, facts, routines, cards, questions and send lines; keeps the caller\'s own', async () => {
    const me = seeded.members.admin
    const other = await person(openStores(env), { email: `admin2-${token()}@example.test`, subject: `admin2-${token()}`, role: 'admin' })
    const tag = token()
    const ids = (who: string) => ({ chat: `c_${who}${tag}`, run: `r_${who}${tag}`, turn: `t_${who}${tag}`, tool: `toolu_${who}${tag}`, job: `j_${who}${tag}` })
    const mine = ids('MINE')
    const theirs = ids('THEIRS')
    const routineChat = ids('ROUTINE')
    const month = `2098-${String(Math.floor(Math.random() * 12) + 1).padStart(2, '0')}`
    const usage = db.prepare(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, settled_micro, final, created_at_ms, settled_at_ms, stamp, job_id)
      VALUES (?, ?, ?, ?, 'sonnet', ?, 250000, 200000, 1, ?, ?, 'stamp', ?)`)
    const fact = db.prepare("INSERT INTO memories (id, scope, owner_id, text, status, source_chat_id, created_by, created_at_ms, updated_at_ms) VALUES (?, 'brand', NULL, ?, 'active', ?, ?, ?, ?)")
    const card = db.prepare(`INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, run_id, turn_id, tool_use_id, job_id, account_id,
        account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
      VALUES (?, 1, 'waiting', 'ask', ?, 'tool', ?, ?, ?, ?, ?, ?, ?, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', ?, 1, 1, '{"title":"t","lines":[],"label":"Shopify","nudge":false}', 1, 1, 1)`)
    const question = db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, 'Which one?', '["A","B"]', 'open', ?, ?)`)
    const send = db.prepare("INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, ?, 'notify.send', 'notice', ?, ?, ?)")
    const qid = () => `q_${token().padEnd(22, 'x').slice(0, 22)}`
    const [myQuestion, theirQuestion, routineQuestion] = [qid(), qid(), qid()]
    await db.batch([
      db.prepare('INSERT INTO usage_months (month, cap_micro) VALUES (?, 1000000)').bind(month),
      usage.bind(mine.turn, mine.run, mine.chat, me, month, BASE, BASE, mine.job),
      usage.bind(theirs.turn, theirs.run, theirs.chat, other, month, BASE, BASE, theirs.job),
      fact.bind(`mem_${token()}`, `MYFACT${tag}`, mine.chat, me, BASE, BASE),
      fact.bind(`mem_${token()}`, `THEIRFACT${tag}`, theirs.chat, other, BASE, BASE),
      card.bind(`ac_mine${tag}`, 'chat', me, me, mine.chat, mine.run, mine.turn, mine.tool, mine.job, `h_mine${tag}`),
      card.bind(`ac_theirs${tag}`, 'chat', other, other, theirs.chat, theirs.run, theirs.turn, theirs.tool, theirs.job, `h_theirs${tag}`),
      // A routine's card the caller is the asker of: its chat is the routine principal's, so its ids still go.
      card.bind(`ac_routine${tag}`, 'routine', me, me, routineChat.chat, routineChat.run, routineChat.turn, routineChat.tool, null, `h_routine${tag}`),
      question.bind(myQuestion, mine.chat, mine.turn, mine.tool, me, 'owner', BASE, BASE + 1),
      question.bind(theirQuestion, theirs.chat, theirs.turn, theirs.tool, 'admins', 'admins', BASE, BASE + 1),
      question.bind(routineQuestion, routineChat.chat, routineChat.turn, `${routineChat.tool}q`, me, 'creator', BASE, BASE + 1),
      send.bind(BASE, me, `n_mine${tag}`, JSON.stringify({ action: 'notify.send', runId: mine.run }), `req-${token()}`),
      send.bind(BASE, other, `n_theirs${tag}`, JSON.stringify({ action: 'notify.send', runId: theirs.run }), `req-${token()}`),
    ])
    // A connected tool's answer to a switch write (`result_json`'s `result`): the asker's own export only.
    const answerOf = (who: string) => JSON.stringify({ ref: `ref_${who}`, result: `ANSWER_${who}${tag}` })
    await db.batch([
      db.prepare('UPDATE outbox_actions SET result_json = ? WHERE id = ?').bind(answerOf('mine'), `ac_mine${tag}`),
      db.prepare('UPDATE outbox_actions SET result_json = ? WHERE id = ?').bind(answerOf('theirs'), `ac_theirs${tag}`),
      db.prepare("UPDATE outbox_actions SET request_id = 'req_' || id WHERE id IN (?, ?)").bind(`ac_mine${tag}`, `ac_theirs${tag}`),
      db.prepare('UPDATE outbox_actions SET result_json = ? WHERE id = ?').bind(answerOf('routine'), `ac_routine${tag}`),
    ])
    // A change an approver asked for: on their own card it is theirs alone; on an admins card, any Admin's to read.
    const noted = (who: string, asker: string, kind: 'person' | 'admins') => [
      card.bind(`ac_note_${who}${tag}`, 'chat', asker, kind === 'admins' ? 'role:admin' : asker, `c_n${who}${tag}`, null, null, null, null, `h_note_${who}${tag}`),
      db.prepare("UPDATE outbox_actions SET state = 'denied', approver_kind = ?, change_note = ?, change_note_by = ? WHERE id = ?").bind(kind, `NOTE_${who}${tag}`, other, `ac_note_${who}${tag}`),
    ]
    await db.batch([...noted('theirs', other, 'person'), ...noted('mine', me, 'person'), ...noted('admins', other, 'admins')])
    // A fix from Today: who took which problem is the brand's, its task is the starter's.
    const fix = db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, 'p_1', ?, ?, ?)")
    await db.batch([
      db.prepare('DELETE FROM today_fixes'),
      fix.bind(`fx_mine${tag}`, 'late-orders', mine.chat, me, BASE),
      fix.bind(`fx_theirs${tag}`, 'unpaid-orders', theirs.chat, other, BASE),
    ])
    const mineRoutine = await insertRoutine(routine({ creator_id: me, checked_until_ms: BASE, source_chat_id: mine.chat }))
    const theirRoutine = await insertRoutine(routine({ creator_id: other, checked_until_ms: BASE, source_chat_id: theirs.chat }))

    const x = await exportFor({ kind: 'person', memberId: me })
    // Nothing of the other Admin's or of the routine's chat leaks, in any store.
    for (const id of [...Object.values(theirs), ...Object.values(routineChat), `${routineChat.tool}q`, `ANSWER_theirs${tag}`, `ANSWER_routine${tag}`]) expect(x.text.includes(id), id).toBe(false)
    expect(JSON.parse(x.rows('outbox_actions').find(r => r.id === `ac_theirs${tag}`)!.result_json as string)).toEqual({ ref: 'ref_theirs' })
    expect(JSON.parse(x.rows('outbox_actions').find(r => r.id === `ac_mine${tag}`)!.result_json as string)).toEqual({ ref: 'ref_mine', result: `ANSWER_mine${tag}` })
    const note = (who: string) => x.rows('outbox_actions').find(r => r.id === `ac_note_${who}${tag}`)
    expect(x.text.includes(`NOTE_theirs${tag}`)).toBe(false)
    expect(note('theirs')).toMatchObject({ state: 'denied', asked_by: other })
    expect(note('theirs')).not.toHaveProperty('change_note_by')
    for (const who of ['mine', 'admins']) expect(note(who)).toMatchObject({ change_note: `NOTE_${who}${tag}`, change_note_by: other })
    // Their rows are still there, with who, what and how much.
    expect(x.rows('usage_turns').find(r => r.member_id === other)).toEqual({ member_id: other, model: 'sonnet', month, reserved_micro: 250000, settled_micro: 200000, final: 1, source: null, runner_cost_micro: null, model_micro_json: null })
    expect(x.rows('memories').find(r => r.text === `THEIRFACT${tag}`)).not.toHaveProperty('source_chat_id')
    expect(x.rows('routines').find(r => r.id === theirRoutine.id)).toMatchObject({ creator_id: other })
    expect(x.rows('routines').find(r => r.id === theirRoutine.id)).not.toHaveProperty('source_chat_id')
    expect(x.rows('today_fixes').find(r => r.id === `fx_theirs${tag}`)).toMatchObject({ kind: 'unpaid-orders', started_by: other })
    expect(x.rows('today_fixes').find(r => r.id === `fx_mine${tag}`)).toMatchObject({ chat_id: mine.chat })
    expect(x.rows('outbox_actions').find(r => r.id === `ac_theirs${tag}`)).toMatchObject({ asked_by: other, operation: 'shopify.order.tag_add' })
    expect(x.rows('outbox_actions').find(r => r.id === `ac_theirs${tag}`)).not.toHaveProperty('request_id')
    expect(x.rows('outbox_actions').find(r => r.id === `ac_routine${tag}`)).toMatchObject({ asked_by: me, origin: 'routine' })
    expect(x.rows('questions').find(r => r.id === theirQuestion)).toMatchObject({ asked_of: 'admins', question: 'Which one?' })
    expect(x.rows('questions').find(r => r.id === routineQuestion)).toMatchObject({ asked_of: me, asked_as: 'creator' })
    expect(JSON.parse(x.rows('audit_log').find(r => r.target_id === `n_theirs${tag}`)!.args_json as string)).toEqual({ action: 'notify.send' })
    // The caller's own keep every id.
    expect(x.rows('usage_turns').find(r => r.member_id === me && r.turn_id === mine.turn)).toMatchObject({ run_id: mine.run, chat_id: mine.chat, job_id: mine.job, created_at_ms: BASE, settled_at_ms: BASE, stamp: 'stamp' })
    expect(x.rows('memories').find(r => r.text === `MYFACT${tag}`)).toMatchObject({ source_chat_id: mine.chat })
    expect(x.rows('routines').find(r => r.id === mineRoutine.id)).toMatchObject({ source_chat_id: mine.chat })
    expect(x.rows('outbox_actions').find(r => r.id === `ac_mine${tag}`)).toMatchObject({ chat_id: mine.chat, run_id: mine.run, turn_id: mine.turn, tool_use_id: mine.tool, job_id: mine.job, request_id: `req_ac_mine${tag}`  })
    expect(x.rows('questions').find(r => r.id === myQuestion)).toMatchObject({ chat_id: mine.chat, turn_id: mine.turn, tool_use_id: mine.tool })
    expect(JSON.parse(x.rows('audit_log').find(r => r.target_id === `n_mine${tag}`)!.args_json as string)).toEqual({ action: 'notify.send', runId: mine.run })
  })
})

// One door, as route 33: a routine run's ids (the slot's chat, run and turn, the Activity line's trace, the Today item's
// run) go to the routine's creator, and a system routine's to an Admin. A second Admin's routine proves the role buys
// nothing.
describe('an Admin\'s export holds a routine run\'s ids only where route 33 shows them (one door, failure 9)', () => {
  it('cuts another Admin\'s routine\'s run ids from slots, Activity and Today; keeps the caller\'s own and the system routine\'s', async () => {
    const me = seeded.members.admin
    const other = await person(openStores(env), { email: `admin2-${token()}@example.test`, subject: `admin2-${token()}`, role: 'admin' })
    const tag = token()
    const runOf = async (who: string, creator: string) => {
      const r = await insertRoutine(routine({ creator_id: creator, checked_until_ms: BASE }))
      const ids = { chat: `rc_${who}${tag}`, run: `r_${who}${tag}`, turn: `t_${who}${tag}` }
      await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'A routine run', ?, ?)").bind(ids.chat, BASE, BASE).run()
      const slot = await insertSlot({ routine_id: r.id, local_date: '2097-01-01', claimed_at_ms: BASE, creator_id: creator, chat_id: ids.chat, run_id: ids.run, turn_id: ids.turn })
      const item = `p_${who}${tag}`
      await db.batch([
        recordActivity(db, { template: 'morning_check_ran', fields: { items: 1 }, trace: ids.run, atMs: BASE }, { source: 'routine-slot', key: slot.slot_key }),
        recordActivity(db, { template: 'routine_lost', fields: {}, trace: ids.run, atMs: BASE }, { source: 'routine-slot', key: `${slot.slot_key}|lost` }),
        db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, 'late-orders', '2097-01-01', ?, ?, ?, ?, ?)")
          .bind(item, slot.slot_key, BASE, ids.run, JSON.stringify({ id: item, title: `Item ${who}`, routineRun: ids.run }), BASE),
      ])
      return { ...ids, slotKey: slot.slot_key, item }
    }
    const mine = await runOf('MINE', me)
    const theirs = await runOf('THEIRS', other)
    const system = await runOf('SYSTEM', 'm_system')

    const x = await exportFor({ kind: 'person', memberId: me })
    for (const id of [theirs.chat, theirs.run, theirs.turn]) expect(x.text.includes(id), id).toBe(false)
    const slot = (k: string) => x.rows('routine_slots').find(r => r.slot_key === k)
    const line = (k: string) => x.rows('activity_lines').find(r => r.source_key === k)
    const item = (id: string) => x.rows('today_items').find(r => r.id === id)
    // Another Admin's routine's run: there, with what happened, without its ids.
    expect(slot(theirs.slotKey)).toMatchObject({ creator_id: other, state: 'ended', outcome: 'done' })
    for (const col of ['chat_id', 'run_id', 'turn_id']) expect(slot(theirs.slotKey)).not.toHaveProperty(col)
    expect(line(theirs.slotKey)).toMatchObject({ template: 'morning_check_ran', trace: null })
    expect(item(theirs.item)).not.toHaveProperty('run_id')
    expect(JSON.parse(item(theirs.item)!.item_json as string)).toEqual({ id: theirs.item, title: 'Item THEIRS' })
    // The caller's own and the system routine's keep every id.
    for (const own of [mine, system]) {
      expect(slot(own.slotKey)).toMatchObject({ chat_id: own.chat, run_id: own.run, turn_id: own.turn })
      expect(line(own.slotKey)).toMatchObject({ trace: own.run })
      expect(item(own.item)).toMatchObject({ run_id: own.run })
      expect(JSON.parse(item(own.item)!.item_json as string)).toMatchObject({ routineRun: own.run })
    }
    // A lost run's line (keyed `<slot_key>|lost`) is matched by its trace, as route 33 matches it.
    expect(x.rows('activity_lines').find(r => r.source_key === `${mine.slotKey}|lost`)).toMatchObject({ trace: mine.run })
    expect(x.rows('activity_lines').find(r => r.source_key === `${theirs.slotKey}|lost`)).toMatchObject({ template: 'routine_lost', trace: null })
    // The computed column never goes out.
    for (const store of ['activity_lines', 'today_items']) expect(x.rows(store).some(r => 'trace_creator' in r), store).toBe(false)
  })

  it('cuts the summary and quiet mark of a teammate\'s personal-connection run; keeps them on the caller\'s own and the system routine\'s', async () => {
    const me = seeded.members.admin
    const teammate = seeded.members.dana
    const tag = token()
    await db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
      VALUES (?, ?, 'Mail', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, ?, 'q', ?, 1)`).bind(`mcp:mail${tag}`, `mail${tag}`, BASE, teammate).run()
    const runOf = async (who: string, creator: string, quiet: 0 | 1) => {
      const r = await insertRoutine(routine({ creator_id: creator, checked_until_ms: BASE }))
      const summary = `SUMMARY_${who}${tag}`
      const report = `REPORT_${who}${tag}`
      const slot = await insertSlot({ routine_id: r.id, local_date: '2097-01-02', claimed_at_ms: BASE, ended_at_ms: BASE + 4321, creator_id: creator, run_id: `r_${who}s${tag}`, turn_id: `t_${who}s${tag}`, summary_text: summary, report_text: report, duration_ms: 4321, quiet })
      return { key: slot.slot_key, summary, report, quiet }
    }
    const theirs = await runOf('THEIRS', teammate, 1)
    const readable = [await runOf('MINE', me, 1), await runOf('SYSTEM', 'm_system', 0)]

    const x = await exportFor({ kind: 'person', memberId: me })
    const slot = (k: string) => x.rows('routine_slots').find(r => r.slot_key === k)
    expect(x.text.includes(theirs.summary)).toBe(false)
    expect(x.text.includes(theirs.report)).toBe(false)
    expect(slot(theirs.key)).toMatchObject({ creator_id: teammate, state: 'ended', outcome: 'done' })
    for (const col of ['chat_id', 'summary_text', 'report_text', 'ended_at_ms', 'duration_ms', 'quiet']) expect(slot(theirs.key)).not.toHaveProperty(col)
    for (const r of readable) expect(slot(r.key)).toMatchObject({ summary_text: r.summary, report_text: r.report, ended_at_ms: BASE + 4321, duration_ms: 4321, quiet: r.quiet })
  })
})
