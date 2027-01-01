// Inhouse in Slack's own tables (0923): the on/off and channels an Admin saves, each person's link, and the inbox that makes
// a repeat delivery do nothing. A link names a member only while they're an active person.
import type { TeammateChannel } from '../../shared/contract/slack.ts'
import type { AuditArgs } from '../../shared/contract/audit.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { auditInsert } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { placeFrom, placeStmt } from './place.ts'
import type { PlaceRow } from './place.ts'
import { readByOthers } from './shared.ts'

/** The workspace it's on in, the bot's own user there, and this brand's address for links back. */
export interface Workspace { teamId: string; botUserId: string; origin: string }
export interface SlackSetup { rev: number; /** Null while off. */ on: Workspace | null; channels: TeammateChannel[] }
/** A sign-in under way lives this long. */
export const LINK_START_MS = 10 * 60_000
/** A delivery another worker took and hasn't finished is taken again after this long. */
export const CLAIM_MS = 60_000
/** A message taken to be said and not said by then is anyone's to say: longer than the slowest send, a file's. */
export const POST_MS = 120_000
/** A Slack thread Inhouse works in, and the task it is. */
export interface SlackThread { chatId: string; ownerId: string; channelId: string; threadTs: string; /** The message that started the task. */ askedTs: string; /** The last message that became a turn: what came before it, the task has read. '0': none yet. */ seenTs: string; shared: boolean; /** The task is in the trash. */ deleted: boolean; /** Its first message isn't up yet, so there's no thread to write in. */ opening: boolean }

/** Something said in a thread. `ts` null: being said now. */
export interface Post { key: string; turnId: string | null; ts: string | null; takenAtMs: number }

const THREAD = 'SELECT t.chat_id AS chatId, c.owner_id AS ownerId, t.channel_id AS channelId, t.thread_ts AS threadTs, t.asked_ts AS askedTs, COALESCE(t.seen_ts, t.asked_ts) AS seenTs, t.shared AS shared, c.deleted_at_ms IS NOT NULL AS deleted, t.thread_ts = t.chat_id AS opening FROM slack_threads t JOIN chats c ON c.id = t.chat_id'
const thread = (r: (Omit<SlackThread, 'shared' | 'deleted' | 'opening'> & { shared: number; deleted: number; opening: number }) | null): SlackThread | null =>
  (r === null ? null : { ...r, shared: r.shared === 1, deleted: r.deleted === 1, opening: r.opening === 1 })

const REV = 'COALESCE((SELECT rev FROM slack_settings WHERE id = 1), 0)'

/** The post that says a message is being worked on: this and the message's ts. It learns its turn once the task has the message. */
export const WORKING = 'working:'
/** A message's key in the inbox: one a message, so Slack's retry finds it taken. */
export const messageKey = (channelId: string, ts: string): string => `message:${channelId}:${ts}`

export function slackStore({ db }: { db: D1Database }) {
  async function setup(): Promise<SlackSetup> {
    const row = await first<{ is_on: number; team_id: string | null; bot_user_id: string | null; app_origin: string | null; rev: number }>(db, stmt('SELECT is_on, team_id, bot_user_id, app_origin, rev FROM slack_settings WHERE id = 1'))
    const channels = await all<TeammateChannel>(db, stmt('SELECT channel_id AS id, name FROM slack_channels ORDER BY lower(name), channel_id'))
    return { rev: row?.rev ?? 0, channels, on: row?.is_on === 1 ? { teamId: row.team_id!, botUserId: row.bot_user_id!, origin: row.app_origin! } : null }
  }

  return {
    setup,

    /** The new setup, or `conflict` with the current one when `ifRev` is stale. */
    async save(input: { on: Workspace | null; channels: TeammateChannel[]; ifRev: number }, at: At): Promise<{ ok: SlackSetup } | { conflict: SlackSetup }> {
      const before = await setup()
      if (before.rev !== input.ifRev) return { conflict: before }
      const stamp = writeStamp(at.requestId)
      const kept = new Set(before.channels.map(c => c.id))
      const wanted = new Set(input.channels.map(c => c.id))
      const added = input.channels.filter(c => !kept.has(c.id)).map(c => c.id)
      const removed = before.channels.filter(c => !wanted.has(c.id)).map(c => c.id)
      const args: AuditArgs = { action: 'slack.settings', on: input.on !== null, added, removed }
      // The settings row takes the write first and carries its stamp; every other statement runs only behind that stamp.
      const mine = 'EXISTS (SELECT 1 FROM slack_settings WHERE id = 1 AND req_id = ?)'
      const stmts: Stmt[] = [
        stmt(
          `INSERT INTO slack_settings (id, is_on, team_id, bot_user_id, app_origin, rev, updated_by, updated_at_ms, req_id)
           SELECT 1, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${REV} = ?
           ON CONFLICT (id) DO UPDATE SET is_on = excluded.is_on, team_id = COALESCE(excluded.team_id, team_id), bot_user_id = COALESCE(excluded.bot_user_id, bot_user_id),
             app_origin = COALESCE(excluded.app_origin, app_origin), rev = excluded.rev, updated_by = excluded.updated_by, updated_at_ms = excluded.updated_at_ms, req_id = excluded.req_id`,
          input.on ? 1 : 0, input.on?.teamId ?? null, input.on?.botUserId ?? null, input.on?.origin ?? null, input.ifRev + 1, at.actorId, at.nowMs, stamp, input.ifRev,
        ),
        ...removed.map(id => stmt(`DELETE FROM slack_channels WHERE channel_id = ? AND ${mine}`, id, stamp)),
        ...input.channels.map(c => stmt(
          `INSERT INTO slack_channels (channel_id, name, added_by, added_at_ms) SELECT ?, ?, ?, ? WHERE ${mine} ON CONFLICT (channel_id) DO UPDATE SET name = excluded.name`,
          c.id, c.name, at.actorId, at.nowMs, stamp,
        )),
        auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: null, requestId: at.requestId }, { table: 'slack_settings', where: '1 = 1', params: [], stamp }),
      ]
      const [saved] = await runBatch(db, stmts)
      return saved!.meta.changes === 1 ? { ok: await setup() } : { conflict: await setup() }
    },

    async dropChannel(channelId: string): Promise<void> {
      await runBatch(db, [stmt('DELETE FROM slack_channels WHERE channel_id = ?', channelId)])
    },

    async linkOf(memberId: string): Promise<{ name: string; atMs: number } | null> {
      return first(db, stmt('SELECT name, linked_at_ms AS atMs FROM slack_links WHERE member_id = ?', memberId))
    },

    /** The active person this Slack account is linked to, or null. */
    async personFor(teamId: string, userId: string): Promise<{ memberId: string; role: MemberRole } | null> {
      return first(db, stmt(
        `SELECT m.id AS memberId, m.role AS role FROM slack_links l JOIN members m ON m.id = l.member_id
         WHERE l.team_id = ? AND l.user_id = ? AND m.kind = 'person' AND m.status = 'active'`, teamId, userId,
      ))
    },

    /** Whether whoever last linked this Slack account was since removed. Their link went with them, so only the audit log knows. */
    async wasRemoved(userId: string): Promise<boolean> {
      return (await first<{ status: string }>(db, stmt(
        `SELECT m.status AS status FROM audit_log a JOIN members m ON m.id = a.actor_id
         WHERE a.action = 'slack.linked' AND json_extract(a.args_json, '$.slackUserId') = ? ORDER BY a.id DESC LIMIT 1`, userId,
      )))?.status === 'removed'
    },

    async startLink(memberId: string, nonce: string, nowMs: number): Promise<void> {
      await runBatch(db, [
        stmt('DELETE FROM slack_link_starts WHERE member_id = ? OR expires_at_ms <= ?', memberId, nowMs),
        stmt('INSERT INTO slack_link_starts (nonce, member_id, expires_at_ms) VALUES (?, ?, ?)', nonce, memberId, nowMs + LINK_START_MS),
      ])
    },

    /** Takes the sign-in `nonce` names, once, for the person who started it only. */
    async takeLinkStart(memberId: string, nonce: string, nowMs: number): Promise<boolean> {
      const [r] = await runBatch(db, [stmt('DELETE FROM slack_link_starts WHERE nonce = ? AND member_id = ? AND expires_at_ms > ?', nonce, memberId, nowMs)])
      return r!.meta.changes === 1
    },

    /** False: that Slack account is another person's. A link left by someone no longer here gives way. */
    async link(who: { teamId: string; userId: string; name: string }, at: At): Promise<boolean> {
      const stamp = writeStamp(at.requestId)
      const [, saved] = await runBatch(db, [
        stmt("DELETE FROM slack_links WHERE team_id = ? AND user_id = ? AND member_id <> ? AND member_id NOT IN (SELECT id FROM members WHERE status = 'active')", who.teamId, who.userId, at.actorId),
        stmt(
          `INSERT INTO slack_links (member_id, team_id, user_id, name, linked_at_ms, req_id)
           SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM slack_links WHERE team_id = ? AND user_id = ? AND member_id <> ?)
           ON CONFLICT (member_id) DO UPDATE SET team_id = excluded.team_id, user_id = excluded.user_id, name = excluded.name, linked_at_ms = excluded.linked_at_ms, req_id = excluded.req_id`,
          at.actorId, who.teamId, who.userId, who.name, at.nowMs, stamp, who.teamId, who.userId, at.actorId,
        ),
        auditInsert(
          { atMs: at.nowMs, actorId: at.actorId, args: { action: 'slack.linked', slackUserId: who.userId }, target: null, requestId: at.requestId },
          { table: 'slack_links', where: 'member_id = ?', params: [at.actorId], stamp },
        ),
      ])
      return saved!.meta.changes === 1
    },

    async unlink(at: At): Promise<void> {
      const stamp = writeStamp(at.requestId)
      const mine = { table: 'slack_links' as const, where: 'member_id = ?', params: [at.actorId], stamp }
      await runBatch(db, [
        stmt('UPDATE slack_links SET req_id = ? WHERE member_id = ?', stamp, at.actorId),
        auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'slack.unlinked' }, target: null, requestId: at.requestId }, mine),
        stmt('DELETE FROM slack_links WHERE member_id = ?', at.actorId),
      ])
    },

    /** Keeps a delivery to act on. False: it's already here, so this one is a repeat. */
    async receive(key: string, payload: unknown, nowMs: number): Promise<boolean> {
      const [r] = await runBatch(db, [stmt('INSERT INTO slack_inbox (key, payload_json, received_at_ms) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING', key, JSON.stringify(payload), nowMs)])
      return r!.meta.changes === 1
    },

    /** Takes a waiting delivery's payload to deal with, or null when it's done or in someone else's hands. */
    async claim(key: string, nowMs: number): Promise<unknown> {
      const row = await first<{ payload_json: string }>(db, stmt(
        'UPDATE slack_inbox SET claimed_at_ms = ? WHERE key = ? AND done_at_ms IS NULL AND (claimed_at_ms IS NULL OR claimed_at_ms <= ?) RETURNING payload_json',
        nowMs, key, nowMs - CLAIM_MS,
      ))
      return row === null ? null : JSON.parse(row.payload_json)
    },

    /** What this delivery became: `as`, or what a try before settled. `over` settles it again. */
    async becomes(key: string, as: string, over = false): Promise<string> {
      return (await first<{ became: string }>(db, stmt(`UPDATE slack_inbox SET became = ${over ? '?' : 'COALESCE(became, ?)'} WHERE key = ? RETURNING became`, as, key)))!.became
    },

    async done(key: string, nowMs: number): Promise<void> {
      await runBatch(db, [stmt('UPDATE slack_inbox SET done_at_ms = ?, payload_json = NULL WHERE key = ?', nowMs, key)])
    },

    /** The deliveries nobody finished in time, oldest first. */
    async left(nowMs: number): Promise<{ key: string; receivedAtMs: number }[]> {
      return all(db, stmt('SELECT key, received_at_ms AS receivedAtMs FROM slack_inbox WHERE done_at_ms IS NULL AND COALESCE(claimed_at_ms, received_at_ms) <= ? ORDER BY received_at_ms LIMIT 20', nowMs - CLAIM_MS))
    },

    /**
     * The messages among `tss` that reach the task as themselves: it has them, as an ask or an answer, or they're still being
     * dealt with. A delivery that ended any other way (no link yet, a channel not turned on, a task that took no more) isn't one.
     */
    async asksAmong(t: Pick<SlackThread, 'chatId' | 'channelId'>, tss: readonly string[]): Promise<Set<string>> {
      const rows = await all<{ ts: string }>(db, stmt(
        `SELECT m.value AS ts FROM json_each(?) m WHERE EXISTS (SELECT 1 FROM slack_inbox WHERE key = ? || m.value AND done_at_ms IS NULL)
          OR EXISTS (SELECT 1 FROM slack_posts WHERE key = ? || m.value AND chat_id = ? AND turn_id IS NOT NULL)`,
        JSON.stringify(tss), messageKey(t.channelId, ''), WORKING, t.chatId))
      return new Set(rows.map(r => r.ts))
    },
    /** The task has the thread up to the message `ts`. Never back: an older ask may be taken up again after a newer one. */
    async sawUpTo(chatId: string, ts: string): Promise<void> {
      await runBatch(db, [stmt('UPDATE slack_threads SET seen_ts = ? WHERE chat_id = ? AND (seen_ts IS NULL OR CAST(seen_ts AS REAL) < CAST(? AS REAL))', ts, chatId, ts)])
    },

    async threadAt(channelId: string, threadTs: string): Promise<SlackThread | null> {
      return thread(await first(db, stmt(`${THREAD} WHERE t.channel_id = ? AND t.thread_ts = ?`, channelId, threadTs)))
    },
    async threadOf(chatId: string): Promise<SlackThread | null> {
      return thread(await first(db, stmt(`${THREAD} WHERE t.chat_id = ?`, chatId)))
    },
    readByOthers: (chatIds: readonly string[]) => readByOthers(db, chatIds),
    placeOf: async (chatId: string): Promise<string | null | undefined> => placeFrom(await first<PlaceRow>(db, placeStmt(chatId))),
    /** The thread's task, made as one in the same write: there's no moment in which it's an ordinary task of the app's. */
    async track(t: Omit<SlackThread, 'seenTs' | 'deleted' | 'opening'>, title: string, nowMs: number): Promise<void> {
      await runBatch(db, [
        stmt('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING', t.chatId, t.ownerId, title, nowMs, nowMs),
        stmt("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, seen_ts, shared, started_at_ms) VALUES (?, ?, ?, ?, '0', ?, ?) ON CONFLICT (chat_id) DO NOTHING", t.chatId, t.channelId, t.threadTs, t.askedTs, t.shared ? 1 : 0, nowMs),
      ])
    },

    /**
     * For the batch that claims a fix from a channel: its task is this channel's from the claim on, so no turn of it, wherever
     * it's sent from, runs as a private one; and its start is kept as a delivery. A task the app made before stays the app's.
     * Until its first message is up, a thread stands under its task's id.
     */
    withFix: (key: string, payload: unknown, channelId: string, made: { requestId: string; nowMs: number }, chatId: string, stands: { sql: string; params: (string | number)[] }): Stmt[] => [
      stmt(
        `INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) SELECT id, ?, id, id, 1, ? FROM chats WHERE id = ? AND req_id = ? ON CONFLICT DO NOTHING`,
        channelId, made.nowMs, chatId, made.requestId),
      stmt(
        `INSERT INTO slack_inbox (key, payload_json, received_at_ms) SELECT ?, ?, ? WHERE EXISTS (${stands.sql}) AND EXISTS (SELECT 1 FROM slack_threads WHERE chat_id = ?) ON CONFLICT DO NOTHING`,
        key, JSON.stringify(payload), made.nowMs, ...stands.params, chatId),
    ],
    /** Whether this delivery is here and still to be dealt with. */
    async waits(key: string): Promise<boolean> {
      return await first(db, stmt('SELECT 1 FROM slack_inbox WHERE key = ? AND done_at_ms IS NULL', key)) !== null
    },
    /** The first message is up (the post `key`), so the thread is there. */
    async opened(chatId: string, key: string): Promise<void> {
      await runBatch(db, [stmt('UPDATE slack_threads SET thread_ts = p.ts, asked_ts = p.ts, seen_ts = p.ts FROM slack_posts p WHERE slack_threads.chat_id = ? AND slack_threads.thread_ts = slack_threads.chat_id AND p.key = ?', chatId, key)])
    },

    /** Takes a message to say. `said`: it's in the thread already; `busy`: someone else is saying it now. */
    async takePost(p: { key: string; chatId: string; turnId: string | null }, nowMs: number): Promise<'mine' | 'said' | 'busy'> {
      const [r] = await runBatch(db, [stmt(
        `INSERT INTO slack_posts (key, chat_id, turn_id, taken_at_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET taken_at_ms = excluded.taken_at_ms WHERE ts IS NULL AND taken_at_ms <= ?`, p.key, p.chatId, p.turnId, nowMs, nowMs - POST_MS,
      )])
      if (r!.meta.changes > 0) return 'mine'
      return (await first<{ ts: string | null }>(db, stmt('SELECT ts FROM slack_posts WHERE key = ?', p.key)))?.ts == null ? 'busy' : 'said'
    },
    async posted(key: string, ts: string): Promise<void> {
      await runBatch(db, [stmt('UPDATE slack_posts SET ts = ? WHERE key = ?', ts, key)])
    },
    /** Remembers a post's message time from a later event that carries it (a press), when the send's own answer was lost. */
    async rememberPost(p: { key: string; chatId: string; turnId: string | null; ts: string }, nowMs: number): Promise<void> {
      await runBatch(db, [stmt(
        `INSERT INTO slack_posts (key, chat_id, turn_id, ts, taken_at_ms) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET ts = excluded.ts WHERE slack_posts.ts IS NULL`,
        p.key, p.chatId, p.turnId, p.ts, nowMs,
      )])
    },
    /** Which turn a message is about, once that's known. */
    async postIsFor(key: string, turnId: string): Promise<void> {
      await runBatch(db, [stmt('UPDATE slack_posts SET turn_id = ? WHERE key = ?', turnId, key)])
    },
    /** The message was taken back. Its row stays, so a late retry doesn't say it again. */
    async tookBack(key: string): Promise<void> {
      await runBatch(db, [stmt("UPDATE slack_posts SET ts = '' WHERE key = ?", key)])
    },
    /** The message didn't go out. Only as this sender took it: a slow one never frees what another has since said. */
    async dropPost(key: string, takenAtMs: number): Promise<void> {
      await runBatch(db, [stmt('DELETE FROM slack_posts WHERE key = ? AND ts IS NULL AND taken_at_ms = ?', key, takenAtMs)])
    },
    async postsLike(chatId: string, prefix: string): Promise<Post[]> {
      return all(db, stmt("SELECT key, turn_id AS turnId, ts, taken_at_ms AS takenAtMs FROM slack_posts WHERE chat_id = ? AND ts IS NOT '' AND substr(key, 1, ?) = ?", chatId, prefix.length, prefix))
    },
  }
}
export type SlackStore = ReturnType<typeof slackStore>
