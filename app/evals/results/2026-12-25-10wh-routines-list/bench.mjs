// The routines list before and after migration 0949, on the real store code and one seeded D1. run.sh copies this file to
// server/zz-10wh.test.ts for the run, so the normal test run never picks it up.
// Before = the same database with 0949's indexes dropped; after = 0949's own statements run. ABAB, 5 runs a side.
import { env } from 'cloudflare:workers'
import { it } from 'vitest'
import { allRoutines, listRoutines } from './routines/store.ts'
import { runActionRows } from './outbox/card.ts'
import { waitingWith } from './outbox/sql.ts'
import { openFixes } from './today/fixes.ts'
import { runFacts } from './routines/summary.ts'
import { chatsIn, countCascade } from '../ops/coverage/chat-watch-connectors/chat-cascade.ts'
import { OWN_CHATS } from '../ops/export/brand-for-caller.ts'

const raw = env.DB
const NOW = 1_765_900_000_000, DAY = 86_400_000
const out = (kind, o) => console.log(`@@${JSON.stringify({ kind, ...o })}`)
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1]

// D1's own count of rows read, for whatever the store code runs.
let read = 0, stmts = 0
const count = r => { read += r.meta.rows_read; stmts++; return r }
class St {
  constructor(sql, params = []) { this.sql = sql; this.params = params }
  bind(...p) { return new St(this.sql, p) }
  real() { return this.params.length ? raw.prepare(this.sql).bind(...this.params) : raw.prepare(this.sql) }
  async all() { return count(await this.real().all()) }
  run() { return this.all() }
  async first(col) { const x = (await this.all()).results[0]; return x === undefined ? null : col ? x[col] : x }
}
const db = { prepare: s => new St(s), batch: async ss => { const rs = await raw.batch(ss.map(s => s.real())); rs.forEach(count); return rs } }

const run = (s, ...p) => (p.length ? raw.prepare(s).bind(...p) : raw.prepare(s)).run()
async function fill(lo, hi, insert, chunk = 20_000) {
  for (let a = lo; a < hi; a += chunk) await run(`WITH RECURSIVE c(x) AS (VALUES(${a}) UNION ALL SELECT x + 1 FROM c WHERE x + 1 < ${Math.min(hi, a + chunk)}) ${insert}`)
}

const CREATE = env.TEST_MIGRATIONS.find(m => m.name.startsWith('0949_')).queries.map(q => q.replace(/--[^\n]*/g, '').trim()).filter(Boolean)
const NAMES = CREATE.map(q => /INDEX (\w+)/.exec(q)[1])
const drop = async () => { for (const n of [...NAMES, 'cand_a', 'cand_b']) await run(`DROP INDEX IF EXISTS ${n}`) }
const side = { before: drop, after: async () => { await drop(); for (const q of CREATE) await run(q) } }

/** `f` on both sides, ABAB, its answers compared as text. */
async function compare(name, f, reps = 5) {
  const r = { before: { ms: [] }, after: { ms: [] } }
  let text
  for (let i = 0; i < reps; i++) {
    for (const s of ['before', 'after']) {
      await side[s]()
      read = 0; stmts = 0
      const t = performance.now()
      const answer = JSON.stringify(await f())
      r[s].ms.push(performance.now() - t)
      if (r[s].read !== undefined && r[s].read !== read) throw new Error(`${name}: rows read moved between runs`)
      r[s].read = read; r[s].stmts = stmts
      text ??= answer
      if (answer !== text) throw new Error(`${name}: the answers differ`)
    }
  }
  const of = x => ({ read: x.read, stmts: x.stmts, ms: +median(x.ms).toFixed(1), range: [Math.min(...x.ms), Math.max(...x.ms)].map(v => +v.toFixed(1)) })
  out('compare', { name, before: of(r.before), after: of(r.after), bytes: text.length, same: true })
}

async function people() {
  for (let i = 1; i <= 50; i++) await run("INSERT INTO members (id, kind, role, status, name, email_norm, subject, created_at_ms) VALUES (?, 'person', ?, 'active', ?, ?, ?, 1)", `m_p${i}`, i <= 3 ? 'admin' : 'member', `Person ${i}`, `p${i}@x.test`, `s${i}`)
}
/** `turns` chat turns of 8 tool calls over a year, and one outbox action for every 5 of them. */
async function chats(from, to) {
  const at = n => `(${NOW} - ${n} * ${Math.floor(365 * DAY / 80_000)})`
  await fill(from / 5, to / 5, `INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) SELECT 'c' || x, 'm_p' || (x % 50 + 1), 'Chat', 1, 1 FROM c`)
  await fill(from * 8, to * 8, `INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, tool_use_id, decision, input_bytes, input_sha256, at_ms) SELECT 't_Benchmark0000' || printf('%07d', x / 8), x % 8, 'c' || (x / 40), 'm_p' || (x / 40 % 50 + 1), 'PreToolUse', 'mcp__apps__shopify_tool_' || (x % 9), 'toolu_' || printf('%024d', x), 'allow', 200, printf('%064x', x), ${at('(x / 8)')} FROM c`)
  await fill(from / 5, to / 5, ACTION(`'ac_' || x`, "'chat'", `'c' || x`, 'x', at('(x * 5)')), 5000)
}
const ACTION = (id, origin, chat, x, at) => `INSERT INTO outbox_actions (id, state, verdict, origin, via, asked_by, approver, chat_id, run_id, turn_id, tool_use_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, report, expires_at_ms, final_at_ms, created_at_ms, updated_at_ms, stamp)
  SELECT ${id}, CASE ${x} % 10 WHEN 0 THEN 'denied' WHEN 1 THEN 'expired' ELSE 'sent' END, 'ask', ${origin}, 'tool', 'm_p1', 'm_p1', ${chat}, 'r' || ${x}, 't' || ${x}, 'tu_' || ${id}, 'slack:workspace', 1, CASE ${x} % 2 WHEN 0 THEN 'slack.channel.post' ELSE 'shopify.order.tag_add' END, 1, '{}', 's', json_object('a', hex(randomblob(250))), 'h' || ${x}, 1, 1, json_object('title', hex(randomblob(400))), 'none', ${at}, ${at}, ${at}, ${at}, 'st' || ${x} FROM c`
/** `n` routines, `runs` ended runs each at `perDay` a day, 8 tool calls a run (one in 8 denied); one in 3 routines drafts, on every 5th run. */
async function routines(tag, n, runs, { perDay = 1, deleted = false } = {}) {
  const total = n * runs, r = `'${tag}' || (x / ${Math.max(runs, 1)})`, i = `(x % ${Math.max(runs, 1)})`
  const at = `(${NOW} - ${i} * ${DAY / perDay})`, chat = `'rc${tag}' || x`
  for (let k = 0; k < n; k++) await run("INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, missed, need, enabled, deleted_at_ms, creator_id, checked_until_ms, created_at_ms, updated_at_ms) VALUES (?, 'team', 'agent', ?, 'Do it', 127, 7, 0, 'skip', 0, 1, ?, 'm_p1', ?, ?, 5)", `${tag}${k}`, `Routine ${k}`, deleted ? NOW - k : null, NOW, k)
  if (total === 0) return
  await fill(0, total, `INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) SELECT ${chat}, 'm_system', 'Run', 1, 1 FROM c`)
  await fill(0, total, `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, run_id, turn_id, outcome, result_text, claimed_at_ms, started_at_ms, ended_at_ms)
    SELECT 's${tag}' || x, ${r}, 'scheduled', date(${at} / 1000, 'unixepoch'), '07:00', 'UTC', ${at}, ${at}, 'ended', ${chat}, 'k' || x, 'Do it', '{}', 1, 'm_p1', 'rr${tag}' || x, 'rt${tag}' || x, 'done', 'All fine', ${at}, ${at}, ${at} FROM c`, 5000)
  await fill(0, total * 8, `INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, tool_use_id, decision, input_bytes, input_sha256, at_ms) SELECT 'rt${tag}' || (x / 8), x % 8, 'rc${tag}' || (x / 8), 'm_p1', 'PreToolUse', 'mcp__apps__shopify_tool_' || (x % 5), 'toolu_' || x, CASE x % 8 WHEN 3 THEN 'deny' ELSE 'allow' END, 200, printf('%064x', x), ${NOW} FROM c`)
  await fill(0, total, `${ACTION(`'ac${tag}' || x`, "'routine'", chat, 'x', at)} WHERE (x / ${runs}) % 3 = 0 AND ${i} % 5 = 0`, 5000)
  await run(`UPDATE routines SET last_slot_key = 's${tag}' || (CAST(substr(id, ${tag.length + 1}) AS INTEGER) * ${runs}) WHERE id LIKE '${tag}%'`)
}
async function noRoutines() {
  await run("DELETE FROM outbox_actions WHERE origin = 'routine'"); await run("DELETE FROM tool_calls WHERE chat_id LIKE 'rc%'")
  await run('UPDATE routines SET last_slot_key = NULL'); await run('DELETE FROM routine_slots'); await run("DELETE FROM routines WHERE origin = 'team'"); await run("DELETE FROM chats WHERE id LIKE 'rc%'")
}
const size = async () => ({ toolCalls: await raw.prepare('SELECT COUNT(*) AS n FROM tool_calls').first('n'), actions: await raw.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first('n') })
const list = () => allRoutines(db)

// Two parts, each on a database of its own: the light lock stops a job after 15 minutes.
it('part 1', { timeout: 880_000 }, async () => {
  await people()
  await compare('empty account', list)
  await routines('a', 12, 23)
  await chats(0, 5_000)
  out('size', { at: '1 month', ...await size() })
  await compare('1 month, 12 routines', list)
  await noRoutines()
  await chats(5_000, 80_000)
  await compare('1 year, no routines', list)
  await routines('n', 12, 0)
  await compare('1 year, 12 routines that never ran', list)
  await noRoutines()
  await routines('a', 1, 365)
  await compare('1 year, 1 routine', list)
  await noRoutines()
  await routines('a', 12, 365)
  out('size', { at: '1 year, 12 routines', ...await size() })
  await compare("1 year, 12 routines, the agent tool's page", () => listRoutines(db, null, 21))
  await compare('1 year, 12 routines', list)
  await others()
  await candidates()
  await writes()
  await routines('d', 50, 30, { deleted: true })
  await compare('1 year, 12 routines and 50 deleted', list)
})

it('part 2', { timeout: 880_000 }, async () => {
  await people()
  await chats(0, 80_000)
  await routines('a', 12, 365)
  await contention()
  await noRoutines()
  await routines('a', 50, 365)
  await compare('1 year, 50 routines', list)
  await noRoutines()
  await routines('f', 12, 365 * 6, { perDay: 6 })
  await compare('1 year, 12 routines at the most runs a day (6)', list)
  // 50 cards waiting across the brand, and a routine with 2,190 runs about to ask for a change: is the same one waiting?
  await run("UPDATE outbox_actions SET state = 'waiting', expires_at_ms = 9e15 WHERE id IN (SELECT id FROM outbox_actions WHERE origin = 'chat' LIMIT 50)")
  const same = waitingWith({ chatId: 'rcf0', origin: 'routine' }, ['h_none'], NOW)
  await compare("the look before a routine's write", async () => (await db.prepare(same.sql).bind(...same.params).all()).results)
  const own = waitingWith({ chatId: 'c3', origin: 'chat' }, ['h_none'], NOW)
  await compare("the look before a chat's write", async () => (await db.prepare(own.sql).bind(...own.params).all()).results)
  await noRoutines()
  await migration()
})

/** The other reads and deletes that look a chat up. */
async function others() {
  for (let i = 0; i < 10; i++) await run("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES (?, ?, ?, ?, 'm_p1', 1)", `fx${i}`, `kind${i}`, `it${i}`, `c${i * 700}`)
  await compare('10 open store fixes', () => openFixes(db, NOW))
  await compare("a run's cards", () => runActionRows(db, { memberId: 'm_p1', role: 'admin' }, 'rca0'))
  await compare("a run's facts", () => runFacts(db, 'rca0', ['rra0'], [], NOW))
  await compare("a person's own tool calls in their export", async () => (await exportCalls('m_p9')).length)
  await compare('count one chat to delete', () => countCascade(db, NO_FILES, chatsIn(['c5']), []))
}
const NO_FILES = { list: async () => ({ objects: [], truncated: false }) }
/** The caller's export of `tool_calls`, page by page as ops/export/export.ts words it. */
async function exportCalls(member) {
  const rows = []
  for (let last = null; ;) {
    const page = (await db.prepare(`SELECT * FROM tool_calls WHERE (chat_id IN (${OWN_CHATS}))${last ? ' AND (turn_id, n) > (?, ?)' : ''} ORDER BY turn_id, n LIMIT ?`)
      .bind(member, ...(last ? [last.turn_id, last.n] : []), 500).all()).results
    rows.push(...page)
    if (page.length < 500) return rows
    last = page.at(-1)
  }
}

/** Other index shapes, on the same data: what the list reads, what a call writes, and the bytes each adds. */
async function candidates() {
  // A task with 200 finished actions and 2 waiting: what reading its waiting ones costs.
  await run(`WITH RECURSIVE c(x) AS (VALUES(1000000) UNION ALL SELECT x + 1 FROM c WHERE x < 1000201) ${ACTION("'ac_b' || x", "'chat'", "'c3'", 'x', '1')}`)
  await run("UPDATE outbox_actions SET state = 'waiting', expires_at_ms = 9e15 WHERE id IN ('ac_b1000000', 'ac_b1000001')")
  const WAITING = "SELECT id FROM outbox_actions WHERE chat_id = 'c3' AND state = 'waiting' AND expires_at_ms > 1"

  const allowed = "WHERE hook = 'PreToolUse' AND decision = 'allow'"
  // One person with a twentieth of the brand's calls, for their export.
  await run("UPDATE chats SET owner_id = 'm_p50' WHERE id IN (SELECT 'c' || value FROM (WITH RECURSIVE c(value) AS (VALUES(0) UNION ALL SELECT value + 1 FROM c WHERE value < 799) SELECT value FROM c))")
  const shapes = {
    'none': [],
    'chosen: tool_calls(chat_id) where allowed, outbox(chat_id, state)': [`tool_calls(chat_id) ${allowed}`, 'outbox_actions(chat_id, state)'],
    'tool_calls only': [`tool_calls(chat_id) ${allowed}`],
    'tool_calls(chat_id), not partial': ['tool_calls(chat_id)', 'outbox_actions(chat_id, state)'],
    'tool_calls(chat_id, tool, n) where allowed': [`tool_calls(chat_id, tool, n) ${allowed}`, 'outbox_actions(chat_id, state)'],
    'outbox(chat_id)': [`tool_calls(chat_id) ${allowed}`, 'outbox_actions(chat_id)'],
    'outbox(chat_id) where routine': [`tool_calls(chat_id) ${allowed}`, "outbox_actions(chat_id) WHERE origin = 'routine'"],
  }
  const bytes = async () => (await raw.prepare('SELECT 1').run()).meta.size_after
  let k = 0, text
  for (const [name, on] of Object.entries(shapes)) {
    await drop()
    const free = await raw.prepare('SELECT 1').run()
    const each = []
    for (const [i, s] of on.entries()) {
      const r = await run(`CREATE INDEX cand_${'ab'[i]} ON ${s}`)
      each.push({ written: r.meta.rows_written, ms: Math.round(r.meta.duration) })
    }
    read = 0
    const answer = JSON.stringify(await list()); const listRead = read
    text ??= answer
    if (answer !== text) throw new Error(`${name}: the answers differ`)
    read = 0; await countCascade(db, NO_FILES, chatsIn(['c5']), [])
    const cascade = read
    read = 0; await exportCalls('m_p50')
    const exported = read
    read = 0; await raw.prepare(WAITING).run().then(count)
    const waiting = read
    read = 0; await openFixes(db, NOW)
    out('candidate', { name, listRead, cascade, exported, waiting, fixes: read, callWrites: await callWrites('allow', k++), deniedWrites: await callWrites('deny', k++), create: each, dbBytes: [free.meta.size_after, await bytes()] })
  }
}
const callWrites = async (decision, k) => (await run("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, 'c1', 'm_p1', 'PreToolUse', 't', ?, 1, 'x', 1) ON CONFLICT (turn_id, n) DO NOTHING", `t_w${k}`, decision)).meta.rows_written

async function writes() {
  let k = 1000
  for (const s of ['before', 'after']) {
    await side[s]()
    const n = await callWrites('allow', k++), denied = await callWrites('deny', k++)
    const a = await run(ACTION("'ac_w' || x", "'chat'", "'c1'", 'x', '1').replace(/^/, `WITH c(x) AS (VALUES (${k++})) `))
    const u = await run("UPDATE outbox_actions SET state = CASE state WHEN 'sent' THEN 'failed' ELSE 'sent' END WHERE id = 'ac_7'")
    out('write', { side: s, toolCall: n, deniedCall: denied, action: a.meta.rows_written, stateChange: u.meta.rows_written })
  }
}

/** Reads and writes in flight together: how long a one-row read waits behind five tabs' lists, and answers under writes. */
async function contention() {
  const waits = { before: [], after: [] }
  for (let i = 0; i < 5; i++) for (const s of ['before', 'after']) {
    await side[s]()
    const lists = Array.from({ length: 5 }, list)
    const t = performance.now()
    await raw.prepare("SELECT id FROM members WHERE id = 'm_p1'").first()
    waits[s].push(performance.now() - t)
    await Promise.all(lists)
  }
  for (const s of ['before', 'after']) out('wait', { side: s, ms: +median(waits[s]).toFixed(1), range: [Math.min(...waits[s]), Math.max(...waits[s])].map(v => +v.toFixed(1)) })
  // The same history of writes on both sides, a list in flight beside each: every list equals the state before or after its write.
  const seen = {}
  for (const s of ['before', 'after']) {
    await side[s]()
    seen[s] = []
    for (let i = 0; i < 20; i++) {
      const tool = `mcp__apps__added_${i}`
      const pre = JSON.stringify(await list())
      const [mid] = await Promise.all([list(), run("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES ('rta0', ?, 'rca0', 'm_p1', 'PreToolUse', ?, 'allow', 1, 'x', 1)", 100 + i, tool)])
      const post = JSON.stringify(await list())
      if (![pre, post].includes(JSON.stringify(mid)) || pre === post) throw new Error('a list under a write is neither state')
      seen[s].push(post)
    }
    await run("DELETE FROM tool_calls WHERE turn_id = 'rta0' AND n >= 100")
  }
  if (JSON.stringify(seen.before) !== JSON.stringify(seen.after)) throw new Error('the answers under writes differ')
  out('concurrent', { writes: 20, same: true })
}

/** The migration's own time on the year, then on five times it, and how long a read queued behind it waits. */
async function migration() {
  for (const grow of [false, true]) {
    if (grow) await chats(80_000, 400_000)
    const sz = await size()
    for (let i = 0; i < 3; i++) {
      await drop()
      const t = performance.now()
      const made = raw.batch(CREATE.map(q => raw.prepare(q)))
      const behind = raw.prepare("SELECT id FROM members WHERE id = 'm_p1'").first().then(() => performance.now() - t)
      const r = await made
      out('migration', { ...sz, ms: Math.round(performance.now() - t), readBehindMs: Math.round(await behind), written: r.map(x => x.meta.rows_written), each: r.map(x => Math.round(x.meta.duration)) })
    }
  }
}
