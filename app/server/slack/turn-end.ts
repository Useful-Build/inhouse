// A finished turn's answer, said in its Slack thread: the agent's text and charts, the files it saved, its question, or why
// it stopped. "Working on it" goes once they're there. A long job says one thing, its end.
//
// A turn that ends in a Slack task schedules `slack-answer:<turnId>` (`slackTurnFinal`). The task waits for the turn's rows
// and files to be in D1, then sends beside the scheduler, which runs one task at a time: a slow upload never holds up
// another turn. Until everything is said the task stays as its own backstop, and each message is said once (say.ts).
import type { JobOutcome } from '../../shared/contract/jobs.ts'
import { MessagePartSchema } from '../../shared/contract/chat.ts'
import { withoutJobDoneLine } from '../../shared/job-done-line.ts'
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { JOB_STOPPED_BODY } from '../do/brand-agent/jobs/notice.ts'
import { SILENT_CANCELS } from '../do/brand-agent/projection.ts'
import type { Scheduler, TaskContext, TaskHandler } from '../do/brand-agent/scheduler.ts'
import { fileStore } from '../files-io/store.ts'
import { isChoiceCard, stepsOf } from '../questions/types.ts'
import type { QuestionRow } from '../questions/types.ts'
import { safeError } from '../safe-error.ts'
import { slackBotOf } from './bot.ts'
import { SLACK_FILE_MAX } from './inbox.ts'
import * as words from './messages.ts'
import { answerMessages } from './render.ts'
import type { TextPart } from './render.ts'
import { must, Refused, TryAgain } from './outcome.ts'
import { once, POST_AGAIN_MS, takeBackWorking } from './say.ts'
import type { SayDeps } from './say.ts'
import type { SlackThread } from './store.ts'

export const SLACK_ANSWER_KIND = 'slack-answer'
const TRIES_MAX = 13
const FILES_MAX = 10

/** `storeFinal`'s hook (core.ts `addFinalHook`). A task's first turn from Slack says it's one, so another costs nothing here. */
export function slackTurnFinal(sql: SqlStorage, scheduler: Pick<Scheduler, 'schedule'>, t: { turn_id: string; chat_id: string; job_id: string | null }, nowMs: number): void {
  if (t.job_id !== null || !inSlack(sql, t.chat_id)) return
  scheduler.schedule({ id: `${SLACK_ANSWER_KIND}:${t.turn_id}`, kind: SLACK_ANSWER_KIND, dueAtMs: nowMs, payload: { tries: 0 } })
}
const inSlack = (sql: SqlStorage, chatId: string) => sql.exec("SELECT 1 FROM turns WHERE chat_id = ? AND substr(client_key, 1, 6) = 'slack_' LIMIT 1", chatId).toArray().length > 0

/** A job's end (`job-end:<jobId>`): its last turn speaks for all of it. */
export const withSlackAnswer = (jobEnd: TaskHandler): TaskHandler => async (task, ctx) => {
  const r = await jobEnd(task, ctx)
  const job = ctx.sql.exec<{ chat_id: string; last_turn_id: string }>('SELECT chat_id, last_turn_id FROM jobs WHERE job_id = ?', task.id.slice('job-end:'.length)).toArray()[0]
  if ('done' in r && job !== undefined && inSlack(ctx.sql, job.chat_id)) {
    ctx.scheduler.schedule({ id: `${SLACK_ANSWER_KIND}:${job.last_turn_id}`, kind: SLACK_ANSWER_KIND, dueAtMs: ctx.nowMs, payload: { tries: 0 } })
  }
  return r
}

type Turn = { turn_id: string; chat_id: string; state: string; outcome: string | null; cancel_why: string | null; job_id: string | null; deferred: number; flushed: number; files: number }
type EndDeps = SayDeps & { db: D1Database; files: Pick<ReturnType<typeof fileStore>, 'readBytes'> }

export const slackAnswer: TaskHandler = async (task, ctx) => {
  const turnId = task.id.slice(SLACK_ANSWER_KIND.length + 1)
  const { tries } = task.payload as { tries: number }
  if (tries >= TRIES_MAX) {
    console.error({ event: 'slack_answer_dropped', turnId })
    return { done: true }
  }
  const again = (atMs: number) => ctx.scheduler.schedule({ id: task.id, kind: SLACK_ANSWER_KIND, dueAtMs: atMs, payload: { tries: tries + 1 } })
  const soon = () => Date.now() + Math.min(500 * 2 ** tries, 5 * 60_000)
  const t = ctx.sql.exec<Turn>(
    `SELECT turn_id, chat_id, state, outcome, cancel_why, job_id, deferred_json IS NOT NULL AS deferred, d1_flushed AS flushed,
       (SELECT COUNT(*) FROM turn_effects e WHERE e.turn_id = t.turn_id) AS files FROM turns t WHERE turn_id = ?`, turnId).toArray()[0]
  if (t === undefined) return { done: true }
  if (!['ended', 'cancelled'].includes(t.state) || t.flushed === 0 || t.files > 0) {
    again(soon())
    return { done: true }
  }
  const d: EndDeps = { db: ctx.env.DB, files: fileStore({ db: ctx.env.DB, bucket: ctx.env.FILES }), store: openStores(ctx.env).slack, bot: slackBotOf(ctx.env, `slack-answer-${turnId}`), now: Date.now }
  // Left due past the slowest send, in case this object stops before the end of it.
  again(Date.now() + POST_AGAIN_MS)
  ctx.waitUntil(sayTurn(d, ctx, t).then(
    () => ctx.scheduler.cancel(task.id),
    (err: unknown) => {
      console.error({ event: 'slack_answer_failed', turnId, error: safeError(err) })
      if (err instanceof Refused) ctx.scheduler.cancel(task.id)
      else again(soon())
    },
  ))
  return { done: true }
}

async function sayTurn(d: EndDeps, ctx: Pick<TaskContext, 'sql'>, t: Turn): Promise<void> {
  const thread = await d.store.threadOf(t.chat_id)
  const { on } = await d.store.setup()
  if (thread === null || on === null) return
  const job = t.job_id === null ? undefined : ctx.sql.exec<{ outcome: JobOutcome }>('SELECT outcome FROM jobs WHERE job_id = ?', t.job_id).toArray()[0]
  const turns = t.job_id === null ? [t.turn_id] : ctx.sql.exec<{ turn_id: string }>('SELECT turn_id FROM turns WHERE job_id = ?', t.job_id).toArray().map(r => r.turn_id)
  if (t.cancel_why === null || !SILENT_CANCELS.includes(t.cancel_why)) await sayAnswer(d, thread, t, { origin: on.origin, turns, outcome: job?.outcome ?? null })
  await takeBackWorking(d, thread, id => id === null || turns.includes(id))
}

async function sayAnswer(d: EndDeps, thread: SlackThread, t: Turn, o: { origin: string; turns: string[]; outcome: JobOutcome | null }): Promise<void> {
  const say = (key: string, send: () => Promise<string>) => once(d, { key, chatId: thread.chatId, turnId: t.turn_id }, send)
  const rows = await all<{ part_json: string }>(d.db, stmt("SELECT part_json FROM chat_messages WHERE turn_id = ? AND role = 'agent' AND part_json IS NOT NULL ORDER BY pos", t.turn_id))
  const texts = rows.map(r => MessagePartSchema.parse(JSON.parse(r.part_json))).filter((p): p is TextPart => p.type === 'text')
    .map(p => ({ ...p, text: withoutJobDoneLine(p.text) })).filter(p => p.text.trim() !== '')
  const files = await all<{ id: string; name: string; bytes: number; r2_key: string }>(d.db, stmt(
    "SELECT id, name, bytes, r2_key FROM chat_files WHERE turn_id IN (SELECT value FROM json_each(?)) AND kind = 'output' AND state = 'saved' AND replaced_at_ms IS NULL ORDER BY created_at_ms, id", JSON.stringify(o.turns)))
  const question = t.deferred === 1 ? await first<QuestionRow>(d.db, stmt('SELECT * FROM questions WHERE turn_id = ?', t.turn_id)) : null
  // The turn stopped to ask, and its question is still on its way to the table.
  if (t.deferred === 1 && question === null) throw new TryAgain('question')

  const stopped = o.outcome !== null ? (o.outcome === 'done' ? null : JOB_STOPPED_BODY[o.outcome]) : t.outcome === 'done' ? null
    : t.outcome === 'failed' ? 'Couldn’t finish this. The task in Inhouse says why.' : 'This was stopped before it finished.'
  const sent = files.filter(f => f.bytes <= SLACK_FILE_MAX).slice(0, FILES_MAX)
  const notes = [
    ...(stopped === null ? [] : [stopped]),
    ...(texts.length === 0 && files.length === 0 && question === null && stopped === null ? ['Done.'] : []),
    ...(sent.length < files.length ? [`${files.length - sent.length === 1 ? 'One more file is' : `${files.length - sent.length} more files are`} in Inhouse.`] : []),
  ]
  const last = [...notes.map(words.section), ...(question?.state === 'open' ? questionBlocks(question, o.origin, thread.chatId) : []), words.taskLine(o.origin, thread.chatId)]
  for (const [i, m] of answerMessages(texts, last).entries()) {
    const text = texts.length > 0 ? m.text : words.plain(question?.question ?? notes[0] ?? 'Inhouse made a file for you.')
    await say(`turn:${t.turn_id}:${i}`, async () => {
      const post = (blocks: unknown[]) => d.bot('post', { channelId: thread.channelId, threadTs: thread.threadTs, text, blocks })
      const r = await post(m.blocks)
      return must(!r.ok && r.error.code === 'upstream_rejected' && m.tables !== null ? await post(m.tables) : r).ts
    })
  }
  for (const f of sent) {
    await say(`file:${f.id}`, async () => {
      const body = await d.files.readBytes({ r2Key: f.r2_key })
      // Deleted from the Library since.
      if (body === null) return 'gone'
      return must(await d.bot('sendFile', { channelId: thread.channelId, threadTs: thread.threadTs, name: f.name, bytes: await new Response(body).arrayBuffer() })).fileId
    })
  }
}

function questionBlocks(q: QuestionRow, origin: string, chatId: string): unknown[] {
  if (isChoiceCard(q)) return [words.section(q.question), words.openTask(origin, chatId)]
  const steps = stepsOf(q)
  return [
    ...steps.map(s => words.section(`${s.question}\n${s.options.map((o, i) => `${steps.length === 1 ? `${i + 1}.` : '•'} ${o}`).join('\n')}`)),
    words.section(steps.length === 1 ? 'Reply here with a number or in your own words.' : 'Reply here with your answers in one message.'),
  ]
}
