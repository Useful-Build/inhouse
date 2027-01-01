// A finished turn's answer, said in its Slack thread: the agent's text and charts, the files it saved, its question, or why
// it stopped. "Working on it" goes once they're there. A long job says one thing, its end.
//
// A turn that ends in a Slack task schedules `slack-answer:<turnId>` (`slackTurnFinal`). The task waits for the turn's rows
// and files to be in D1, then sends beside the scheduler, which runs one task at a time: a slow upload never holds up
// another turn. Until everything is said the task stays as its own backstop, and each message is said once (say.ts).
import type { JobEndCause, JobOutcome } from '../../shared/contract/jobs.ts'
import { MessagePartSchema } from '../../shared/contract/chat.ts'
import { withoutJobDoneLine } from '../../shared/job-done-line.ts'
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { jobStoppedBody } from '../do/brand-agent/jobs/notice.ts'
import { resultNeverRan, SILENT_CANCELS } from '../do/brand-agent/projection.ts'
import type { Scheduler, TaskContext, TaskHandler } from '../do/brand-agent/scheduler.ts'
import { fileStore, IS_RESULT } from '../files-io/store.ts'
import { isChoiceCard, stepsOf } from '../questions/types.ts'
import type { QuestionRow } from '../questions/types.ts'
import { safeError } from '../safe-error.ts'
import { slackBotOf } from './bot.ts'
import { SLACK_FILE_MAX } from './inbox.ts'
import * as words from './messages.ts'
import { answerMessages, answerOf } from './render.ts'
import type { TextPart } from './render.ts'
import { must, Refused, TryAgain } from './outcome.ts'
import { mayWrite } from './room.ts'
import { once, POST_AGAIN_MS, say as postOnce, takeBackWorking } from './say.ts'
import type { SayDeps } from './say.ts'
import { inSlack } from './shared.ts'
import type { Post, SlackThread } from './store.ts'
import { writable } from './thread.ts'

export const SLACK_ANSWER_KIND = 'slack-answer'
/** Some two hours of tries: Slack is back by then, or the thread is gone. */
const TRIES_MAX = 32
const FILES_MAX = 10

/** `storeFinal`'s hook (core.ts `addFinalHook`). A task's first turn from Slack says it's one, so another costs nothing here. */
export function slackTurnFinal(sql: SqlStorage, scheduler: Pick<Scheduler, 'schedule'>, t: { turn_id: string; chat_id: string; job_id: string | null; deferred_json: string | null } & Parameters<typeof resultNeverRan>[0], nowMs: number): void {
  if (resultNeverRan(t)) return
  // A job's steps say nothing, but one that stopped to ask has to ask.
  if ((t.job_id !== null && t.deferred_json === null) || !inSlack(sql, t.chat_id)) return
  scheduler.schedule({ id: `${SLACK_ANSWER_KIND}:${t.turn_id}`, kind: SLACK_ANSWER_KIND, dueAtMs: nowMs, payload: { tries: 0 } })
}

/** A job's end (`job-end:<jobId>`): its last turn speaks for all of it. */
export const withSlackAnswer = (jobEnd: TaskHandler): TaskHandler => async (task, ctx) => {
  const r = await jobEnd(task, ctx)
  const job = ctx.sql.exec<{ chat_id: string; last_turn_id: string }>('SELECT chat_id, last_turn_id FROM jobs WHERE job_id = ?', task.id.slice('job-end:'.length)).toArray()[0]
  if ('done' in r && job !== undefined && inSlack(ctx.sql, job.chat_id)) {
    ctx.scheduler.schedule({ id: `${SLACK_ANSWER_KIND}:${job.last_turn_id}`, kind: SLACK_ANSWER_KIND, dueAtMs: ctx.nowMs, payload: { tries: 0 } })
  }
  return r
}

type Turn = { turn_id: string; chat_id: string; state: string; outcome: string | null; cancel_why: string | null; job_id: string | null; deferred: number; flushed: number; files: number; created_at_ms: number }
type EndDeps = SayDeps & { db: D1Database; files: Pick<ReturnType<typeof fileStore>, 'readBytes'> }

export const slackAnswer: TaskHandler = async (task, ctx) => {
  const turnId = task.id.slice(SLACK_ANSWER_KIND.length + 1)
  const { tries } = task.payload as { tries: number }
  const again = (atMs: number) => ctx.scheduler.schedule({ id: task.id, kind: SLACK_ANSWER_KIND, dueAtMs: atMs, payload: { tries: tries + 1 } })
  const soon = () => Date.now() + Math.min(500 * 2 ** tries, 5 * 60_000)
  const t = ctx.sql.exec<Turn>(
    `SELECT turn_id, chat_id, state, outcome, cancel_why, job_id, created_at_ms, deferred_json IS NOT NULL AS deferred, d1_flushed AS flushed,
       (SELECT COUNT(*) FROM turn_effects e WHERE e.turn_id = t.turn_id) AS files FROM turns t WHERE turn_id = ?`, turnId).toArray()[0]
  if (t === undefined) return { done: true }
  const last = tries >= TRIES_MAX
  if (!last && (!['ended', 'cancelled'].includes(t.state) || t.flushed === 0 || t.files > 0)) {
    again(soon())
    return { done: true }
  }
  const d: EndDeps = { db: ctx.env.DB, files: fileStore({ db: ctx.env.DB, bucket: ctx.env.FILES }), store: openStores(ctx.env).slack, bot: slackBotOf(ctx.env, `slack-answer-${turnId}`), now: Date.now }
  // Left due past the slowest send, in case this object stops before the end of it.
  if (!last) again(Date.now() + POST_AGAIN_MS)
  ctx.waitUntil((last ? Promise.reject(new Refused('too_many_tries')) : sayTurn(d, ctx, t)).then(
    () => ctx.scheduler.cancel(task.id),
    async (err: unknown) => {
      console.error({ event: 'slack_answer_failed', turnId, error: safeError(err) })
      if (!(err instanceof Refused)) return again(soon())
      ctx.scheduler.cancel(task.id)
      await sayLost(d, ctx, t).catch((e: unknown) => console.error({ event: 'slack_answer_dropped', turnId, error: safeError(e) }))
    },
  ))
  return { done: true }
}

/** Slack won't take the answer. The thread says where it is, and no longer that it's being worked on. */
async function sayLost(d: EndDeps, ctx: Pick<TaskContext, 'sql'>, t: Turn): Promise<void> {
  const thread = await d.store.threadOf(t.chat_id)
  const { on, channels } = await d.store.setup()
  if (thread === null || thread.deleted || thread.opening || on === null || !await mayWrite(d, channels, thread)) return
  await postOnce(d, thread, { key: `turn:${t.turn_id}:lost`, turnId: t.turn_id }, words.lostText(on.origin, t.chat_id))
  await takeBackWorking(d, thread, isOver(t, turnsOf(ctx, t)))
}

const turnsOf = (ctx: Pick<TaskContext, 'sql'>, t: Turn): string[] =>
  t.job_id === null ? [t.turn_id] : ctx.sql.exec<{ turn_id: string }>('SELECT turn_id FROM turns WHERE job_id = ?', t.job_id).toArray().map(r => r.turn_id)
/** A "Working on it" of these turns, or one that never learned its turn and is older than this one: a newer one is for what was asked since. */
const isOver = (t: Turn, turns: readonly string[]) => (p: Post): boolean => (p.turnId === null ? p.takenAtMs <= t.created_at_ms : turns.includes(p.turnId))

async function sayTurn(d: EndDeps, ctx: Pick<TaskContext, 'sql' | 'chats'>, t: Turn): Promise<void> {
  const thread = await d.store.threadOf(t.chat_id)
  const { on, channels } = await d.store.setup()
  if (thread === null || on === null) return
  const job = t.job_id === null ? undefined : ctx.sql.exec<{ outcome: JobOutcome | null; end_cause: JobEndCause | null }>('SELECT outcome, end_cause FROM jobs WHERE job_id = ?', t.job_id).toArray()[0]
  const turns = turnsOf(ctx, t)
  // The runner names a turn's first 50 refused files and counts the rest.
  const refusedMore = ctx.sql.exec<{ n: number }>('SELECT COALESCE(SUM(refused_more), 0) AS n FROM turns WHERE turn_id IN (SELECT value FROM json_each(?))', JSON.stringify(turns)).one().n
  if (!thread.deleted && (t.cancel_why === null || !SILENT_CANCELS.includes(t.cancel_why))) {
    const up = await writable(d, channels, thread)
    if (up !== null) await sayAnswer(d, up, t, { origin: on.origin, botUserId: on.botUserId, turns, outcome: job?.outcome ?? null, cause: job?.end_cause ?? null, refusedMore, waits: ctx.chats.status(t.chat_id).waiting })
  }
  await takeBackWorking(d, thread, isOver(t, turns))
}

async function sayAnswer(d: EndDeps, thread: SlackThread, t: Turn, o: { origin: string; botUserId: string; turns: string[]; outcome: JobOutcome | null; cause: JobEndCause | null; refusedMore: number; waits: boolean }): Promise<void> {
  const say = (key: string, send: () => Promise<string>) => once(d, { key, chatId: thread.chatId, turnId: t.turn_id }, send)
  // A job that ended while it waited for an answer: this turn has asked its question already, so only the end is new.
  const endedWaiting = t.deferred === 1 && o.outcome !== null
  const asks = t.deferred === 1 && !endedWaiting
  // Messages and questions are indexed by chat, not by turn, and a job never leaves its chat.
  const rows = endedWaiting ? [] : await all<{ part_json: string }>(d.db, stmt("SELECT part_json FROM chat_messages WHERE chat_id = ? AND turn_id = ? AND role = 'agent' AND part_json IS NOT NULL ORDER BY pos", t.chat_id, t.turn_id))
  const texts = answerOf(rows.map(r => JSON.parse(r.part_json) as { type?: unknown })
    // Only the text is said, and only it is checked: a newer server may have stored a kind of part this one doesn't know.
    .filter(p => p.type === 'text').map(p => MessagePartSchema.parse(p) as TextPart)
    .map(p => ({ ...p, text: withoutJobDoneLine(p.text) })).filter(p => p.text.trim() !== ''))
  // The results the agent chose first, in its order, then what it saved besides. No draft, and nothing deleted since.
  const files = await all<{ id: string; name: string; bytes: number; r2_key: string }>(d.db, stmt(
    `SELECT f.id, f.name, f.bytes, f.r2_key FROM chat_files f WHERE f.turn_id IN (SELECT value FROM json_each(?)) AND f.kind = 'output' AND f.state = 'saved' AND f.replaced_at_ms IS NULL AND ${IS_RESULT}
       AND NOT EXISTS (SELECT 1 FROM library_marks m WHERE m.file_id = f.id AND m.source = 'chat' AND m.deleted_at_ms IS NOT NULL)
     ORDER BY COALESCE(f.pick, 0) = 0, f.pick, f.created_at_ms, f.id`, JSON.stringify(o.turns)))
  // The files Inhouse refused to save, but for those saved since. A job that stops to ask says nothing of them yet: a later step may still save one.
  const jobGoesOn = t.job_id !== null && o.outcome === null
  const notSaved = jobGoesOn ? [] : (await all<{ name: string }>(d.db, stmt(
    `SELECT json_extract(m.extra_json, '$.refused.name') AS name FROM chat_messages m
     WHERE m.chat_id = ? AND m.turn_id IN (SELECT value FROM json_each(?)) AND m.role = 'event' AND json_extract(m.extra_json, '$.refused') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM chat_files f WHERE f.chat_id = m.chat_id AND f.kind = 'output' AND f.state = 'saved'
         AND f.path = 'outputs/' || json_extract(m.extra_json, '$.refused.name') AND f.created_at_ms > m.at_ms)
     GROUP BY name ORDER BY MIN(m.pos)`, t.chat_id, JSON.stringify(o.turns)))).map(r => r.name)
  const question = asks ? await first<QuestionRow>(d.db, stmt('SELECT * FROM questions WHERE chat_id = ? AND turn_id = ?', t.chat_id, t.turn_id)) : null
  // The task waits on its question, which is still on its way to the table. One it gave up on never gets there.
  if (asks && question === null && o.waits) throw new TryAgain('question')

  const stopped = o.outcome !== null ? (o.outcome === 'done' ? null : jobStoppedBody(o.outcome, o.cause)) : t.outcome === 'done' ? null
    : t.outcome === 'failed' ? 'Couldn’t finish this. The task in Inhouse says why.' : 'This was stopped before it finished.'
  const sent = files.filter(f => f.bytes <= SLACK_FILE_MAX).slice(0, FILES_MAX)
  const notes = [
    ...(stopped === null ? [] : [stopped]),
    ...(texts.length === 0 && files.length === 0 && question === null && stopped === null && notSaved.length === 0 ? ['Done.'] : []),
    ...(notSaved.length > 0 ? [words.notSavedText(notSaved, o.refusedMore)] : []),
    ...(sent.length < files.length ? [`${files.length - sent.length === 1 ? 'One more file is' : `${files.length - sent.length} more files are`} in Inhouse.`] : []),
  ]
  const last = [...notes.map(words.section), ...(question?.state === 'open' ? questionBlocks(question, o.origin, thread.chatId) : []), words.taskLine(o.origin, thread.chatId)]
  for (const [i, m] of answerMessages(texts, last, o.origin).entries()) {
    const text = texts.length > 0 ? m.text : words.plain((question?.question ?? notes[0] ?? 'Inhouse made a file for you.').slice(0, 500))
    await say(`turn:${t.turn_id}:${endedWaiting ? 'end' : i}`, async () => {
      const post = (blocks: unknown[]) => d.bot('post', { channelId: thread.channelId, threadTs: thread.threadTs, text, blocks })
      const r = await post(m.blocks)
      return must(!r.ok && r.error.code === 'upstream_rejected' && m.tables !== null ? await post(m.tables) : r).ts
    })
  }
  const refused: string[] = []
  const seenFiles = sent.length === 0 ? new Map<string, string>() : await filesSince(d, thread, o.botUserId, await answerTsOf(d, thread.chatId, t.turn_id))
  for (const f of sent) {
    try {
      await once(d, { key: `file:${f.id}`, chatId: thread.chatId, turnId: t.turn_id }, async () => {
        const body = await d.files.readBytes({ r2Key: f.r2_key })
        // Deleted from the Library since.
        if (body === null) return 'gone'
        return must(await d.bot('sendFile', { channelId: thread.channelId, threadTs: thread.threadTs, name: f.name, bytes: await new Response(body).arrayBuffer() })).fileId
      }, async () => seenFiles.get(f.name) ?? null)
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      console.error({ event: 'slack_file_refused', turnId: t.turn_id, error: safeError(err) })
      refused.push(f.name)
    }
  }
  if (refused.length > 0) await postOnce(d, thread, { key: `turn:${t.turn_id}:files`, turnId: t.turn_id }, words.filesRefusedText(refused, o.origin, thread.chatId))
}

/** The last answer message's Slack time for this turn: every file came after it, so a file before it is not this turn's. */
async function answerTsOf(d: EndDeps, chatId: string, turnId: string): Promise<number> {
  const posts = (await d.store.postsLike(chatId, `turn:${turnId}:`)).filter(p => p.key !== `turn:${turnId}:files` && typeof p.ts === 'string' && p.ts !== '')
  if (posts.length === 0) throw new Error('slack: no answer message before its files')
  const ts = Math.max(...posts.map(p => Number(p.ts)))
  if (!Number.isFinite(ts)) throw new Error('slack: answer message has no Slack time')
  return ts
}

/** Files Inhouse shared in this thread since `sinceTs`, by name, with their message time: a lost answer sent one already. */
async function filesSince(d: EndDeps, thread: SlackThread, botUserId: string, sinceTs: number): Promise<Map<string, string>> {
  const beforeTs = `${Math.floor((d.now() + 60_000) / 1000)}.000000`
  const seen = must(await d.bot('thread', { channelId: thread.channelId, threadTs: thread.threadTs, beforeTs }))
  const out = new Map<string, string>()
  for (const m of seen.messages) {
    if (m.userId !== botUserId || Number(m.ts) <= sinceTs) continue
    for (const name of m.files ?? []) if (!out.has(name)) out.set(name, m.ts)
  }
  return out
}

function questionBlocks(q: QuestionRow, origin: string, chatId: string): unknown[] {
  if (isChoiceCard(q)) return [words.section(q.question), words.openTask(origin, chatId)]
  const steps = stepsOf(q)
  return [
    ...steps.map(s => words.section(`${s.question}\n${s.options.map((o, i) => `${steps.length === 1 ? `${i + 1}.` : '•'} ${o}`).join('\n')}`)),
    words.section(steps.length === 1 ? 'Reply here with a number or in your own words.' : 'Reply here with your answers in one message.'),
  ]
}
