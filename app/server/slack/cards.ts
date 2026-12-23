// A waiting change as a card in its Slack thread: exactly what it does, with Approve, No and Change something, and once
// it's answered who did and what came of it. A refund, spending, a message to a customer or a connected tool's call (whose
// effect no one reviewed) shows only that it waits, and opens in Inhouse, where the whole card is.
//
// The buttons carry what the card showed (its revision, a batch's length and totals, a fix's steps), so the outbox refuses a
// yes to anything else. They decide nothing themselves: clicks.ts settles who pressed, then answers as the app does.
import { z } from 'zod'
import { ActionIdSchema } from '../../shared/contract/actions.ts'
import type { ActionCard } from '../../shared/contract/actions.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { QUESTION_ANSWER_MAX_CHARS } from '../../shared/question-answers.ts'
import { first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import type { TaskHandler } from '../do/brand-agent/scheduler.ts'
import { cardsOf } from '../outbox/card.ts'
import type { StoredCard } from '../outbox/card.ts'
import { cardRow, stepsOfOne } from '../outbox/group/read.ts'
import { operationEntry } from '../outbox/operations/index.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { safeError } from '../safe-error.ts'
import { slackBotOf } from './bot.ts'
import { linkButton, plain, section, taskUrl } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { must, Refused, TryAgain } from './outcome.ts'
import { once, POST_AGAIN_MS } from './say.ts'
import type { SayDeps } from './say.ts'
import type { SlackThread } from './store.ts'

/** What a button stands for: the card as it was shown. */
export const ShownSchema = z.strictObject({
  id: ActionIdSchema, rev: z.number().int(), yes: z.enum(['once', 'approve']),
  upTo: z.number().int().optional(), records: z.number().int().optional(), units: z.number().int().optional(), steps: z.number().int().optional(),
})
export type Shown = z.infer<typeof ShownSchema>

/** Slack takes 3,000 characters in a section; a card that says more is read in Inhouse. */
const WORDS_MAX = 2900
const count = (n: number) => n.toLocaleString('en-US')

/** Why a card isn't answered in Slack, as the subject of its sentence; null when it is. Anything not known to be harmless is a reason. */
export function onlyInApp(rows: readonly Pick<OutboxActionRow, 'operation' | 'card_json'>[], card: ActionCard): string | null {
  for (const r of rows) {
    const entry = operationEntry(r.operation)
    if (entry === null || entry.connector === 'mcp' || (JSON.parse(r.card_json) as StoredCard).spend !== undefined || card.spend !== undefined || card.movesMoney) {
      return rows.length > 1 ? 'A fix' : `A change in ${card.tool.label}`
    }
    if (entry.effects.money) return entry.key === 'shopify.refund.create' ? 'A refund' : 'Something that moves money'
    if ((entry.effects.customer && entry.customerNotTold !== true) || entry.effects.access) return 'Something a customer sees'
  }
  return whatItDoes(card).join('\n').length > WORDS_MAX ? 'A long change' : null
}

/** Everything the card says it does, as its card in Inhouse. Never a customer's name: a channel reads this. */
function whatItDoes(card: ActionCard): string[] {
  const namesIn = (d: ActionCard['detail'] | null) => (d?.rows ?? []).flatMap(r => r.order ?? r.product ?? [])
  const listOf = (c: Pick<ActionCard, 'lines' | 'batch' | 'detail'>) => {
    const { batch } = c
    if (batch === undefined) return [...c.lines, ...(c.detail?.rows ?? []).flatMap(r => namesIn({ rows: [r] }).map(name => `${r.ref}: ${name}`))]
    const more = batch.itemCount - batch.firstLines.length
    const lines = batch.firstLines.map((l, i) => [l, ...namesIn(batch.firstDetails?.[i] ?? null)].join(' · '))
    return more > 0 ? [...lines, `And ${count(more)} more.`] : lines
  }
  return card.steps ? card.steps.items.flatMap(s => [`${s.n}. ${s.title}`, ...listOf(s).map(l => `    ${l}`)]) : listOf(card)
}

const factsOf = (card: ActionCard) => [
  [...new Set(card.steps ? card.steps.items.map(s => s.tool.label) : [card.tool.label])].join(', '),
  ...(card.records > 1 ? [`${count(card.records)} records`] : []), ...(card.reversible ? [] : ['Can’t be taken back']),
].join(' · ')

/** Who answered it and what came of it. Null while it waits. */
export function outcomeText(card: ActionCard, who: string): string | null {
  const said = `Approved by ${who}.`
  const batch = card.batch?.itemCount ?? 0, failed = card.batch?.failedCount ?? 0
  switch (card.state) {
    case 'waiting': return null
    case 'approved': case 'sending': return `${said} It’s going out now.`
    case 'sent':
      if (card.steps) return `${said} ${card.result ?? ''}`.trim()
      if (card.toolError) return `${said} It didn’t work.`
      if (card.partDone) return `${said} Only part of it was done.`
      if (batch > 0) return `${said} ${count(batch - failed)} of ${count(batch)} done.${failed > 0 ? ` ${count(failed)} didn’t go through.` : ''}`
      return `${said} ${card.records > 1 ? `${count(card.records)} of ${count(card.records)} done.` : 'Done.'}`
    case 'failed': return `${said} ${card.steps ? card.result ?? '' : batch > 0 ? `0 of ${count(batch)} done.` : card.result ?? 'It didn’t go through.'}`.trim()
    case 'needs_check': return `${said} It isn’t clear whether all of it was done. Check it in Inhouse.`
    case 'denied': return card.changeNote === undefined ? `${who} said no. Nothing changed.` : `${who} asked for a change. Nothing changed yet.`
    case 'undone': case 'withdrawn': return card.lapsed ?? 'This was taken back. Nothing changed.'
    case 'expired': return card.lapsed ?? 'No one answered in 7 days. Nothing changed.'
  }
}

/** `answerable`: someone who reads this thread may answer it. */
export function cardMessage(o: { card: ActionCard; appOnly: string | null; who: string; origin: string; chatId: string; answerable: boolean }): SlackMessage {
  const { card, appOnly } = o
  const outcome = outcomeText(card, o.who)
  const admins = card.approverKind === 'admins'
  const page = outcome === null && admins ? `${o.origin}/#/approvals` : taskUrl(o.origin, o.chatId)
  const title = (appOnly ?? card.title) + (outcome === null ? '?' : '')
  if (outcome === null && appOnly !== null) {
    const text = `${appOnly} is waiting for ${admins ? 'an Admin' : 'you'}.`
    return { text: plain(text), blocks: [section(text), section('It’s approved in Inhouse, where you see the whole card.'), linkButton('Review in Inhouse', page)] }
  }
  const head = [{ type: 'header', text: { type: 'plain_text', text: title.length > 150 ? `${title.slice(0, 149)}…` : title } }]
  // A header holds 150 characters; the rest of a longer title is never lost.
  const body = appOnly !== null ? [] : [...(title.length > 150 ? [title] : []), ...whatItDoes(card)]
  const text = body.length === 0 ? [] : [section(body.join('\n'))]
  if (outcome !== null) {
    const failed = card.batch?.failedCount
    const look = failed ? `See the ${count(failed)} in Inhouse` : ['failed', 'needs_check'].includes(card.state) || card.partDone || card.toolError ? 'Open in Inhouse' : null
    return { text: plain(`${title}. ${outcome}`), blocks: [...head, section(outcome), ...(look === null ? [] : [linkButton(look, page)])] }
  }
  const shown: Shown = {
    id: card.id, rev: card.rev, yes: card.kind === 'ask' ? 'once' : 'approve',
    ...(card.batch && !card.steps ? { upTo: card.batch.itemCount, records: card.batch.totals.records, units: card.batch.totals.units } : {}),
    ...(card.steps ? { steps: card.steps.items.length } : {}),
  }
  const button = (label: string, action_id: ClickId, style?: 'primary') => ({ type: 'button', text: { type: 'plain_text', text: label }, action_id, value: JSON.stringify(shown), ...(style ? { style } : {}) })
  const waits = admins ? 'An Admin has to approve this.' : null
  return {
    text: plain(title),
    blocks: [
      ...head, ...text, { type: 'context', elements: [{ type: 'plain_text', text: factsOf(card) }] }, ...(waits === null ? [] : [section(waits)]),
      ...(o.answerable ? [{ type: 'actions', elements: [button(card.steps ? `Approve all ${card.steps.items.length} steps` : 'Approve', 'card_yes', 'primary'), button('No', 'card_no'), button('Change something', 'card_change')] }]
        : [linkButton('Open in Inhouse', page)]),
    ],
  }
}
export type ClickId = 'card_yes' | 'card_no' | 'card_change'

export const CHANGE_FORM = 'card_change_form'
export const CHANGE_FIELD = 'note'
/** `kept` comes back with what they write. */
export const changeForm = (kept: string) => ({
  type: 'modal', callback_id: CHANGE_FORM, private_metadata: kept,
  title: { type: 'plain_text', text: 'Change something' }, submit: { type: 'plain_text', text: 'Send' }, close: { type: 'plain_text', text: 'Cancel' },
  blocks: [{
    type: 'input', block_id: CHANGE_FIELD, label: { type: 'plain_text', text: 'What should be different?' },
    hint: { type: 'plain_text', text: 'Nothing goes out. Inhouse comes back with a new card.' },
    element: { type: 'plain_text_input', action_id: CHANGE_FIELD, multiline: true, max_length: QUESTION_ANSWER_MAX_CHARS },
  }],
})

/** The card `row` is on, and whether it's answered in Slack at all. */
export async function shownCard(db: D1Database, row: OutboxActionRow, nowMs: number): Promise<{ card: ActionCard; appOnly: string | null }> {
  // As someone who may answer it, so the card says everything; who may is the outbox's to settle at the answer.
  const card = (await cardsOf(db, [row], { memberId: row.approver, role: 'admin' }, nowMs))[0]!
  const steps = row.group_id === null ? [row] : await stepsOfOne(db, row.group_id)
  return { card, appOnly: onlyInApp(steps, card) }
}

/** Whoever answered it, by the name Inhouse has for them. A No is written down only in the audit log, whose newest lines are read first. */
async function whoAnswered(db: D1Database, row: OutboxActionRow): Promise<string> {
  const id = row.approved_by ?? row.change_note_by ?? (row.state !== 'denied' ? null
    : (await first<{ actor_id: string }>(db, stmt("SELECT actor_id FROM audit_log WHERE action = 'action.answered' AND json_extract(args_json, '$.actionId') = ? ORDER BY id DESC LIMIT 1", row.id)))?.actor_id)
  return id == null ? 'Someone' : (await first<{ name: string }>(db, stmt('SELECT name FROM members WHERE id = ?', id)))?.name ?? 'Someone'
}

export type CardDeps = SayDeps & { db: D1Database }
const postKey = (actionId: string) => `action:${actionId}`

/** Shows the card as it is now: posted once while it waits, and edited in place after. It does nothing for a task that isn’t in Slack. */
export async function showCard(d: CardDeps, actionId: string): Promise<void> {
  const row = await cardRow(d.db, actionId)
  const thread = row === null ? null : await d.store.threadOf(row.chat_id)
  const { on } = await d.store.setup()
  if (row === null || thread === null || on === null) return
  const key = postKey(row.id)
  const post = (await d.store.postsLike(thread.chatId, key))[0]
  // A change nobody was asked about (it's always allowed) has no card.
  if (post === undefined && row.state !== 'waiting') return
  const { card, appOnly } = await shownCard(d.db, row, d.now())
  const message = cardMessage({ card, appOnly, who: await whoAnswered(d.db, row), origin: on.origin, chatId: thread.chatId, answerable: await answerable(d.db, row, thread) })
  if (post?.ts == null) await once(d, { key, chatId: thread.chatId, turnId: row.turn_id }, async () => must(await d.bot('post', { channelId: thread.channelId, threadTs: thread.threadTs, ...message })).ts)
  else must(await d.bot('edit', { channelId: thread.channelId, ts: post.ts, ...message }))
}

/** In a DM only its owner presses, so a card for an Admin has buttons there only for one. */
async function answerable(db: D1Database, row: OutboxActionRow, thread: SlackThread): Promise<boolean> {
  if (thread.shared || row.approver_kind !== 'admins') return true
  return (await first<{ role: MemberRole }>(db, stmt('SELECT role FROM members WHERE id = ?', thread.ownerId)))?.role === 'admin'
}

export const SLACK_CARD_KIND = 'slack-card'
export const slackCardTask = (actionId: string) => `${SLACK_CARD_KIND}:${actionId}`
const TRIES_MAX = 13
/** Cards being sent now. This object is the only one that sends them, and two edits at once could land in the wrong order. */
const sending = new Set<string>()

/**
 * `slack-card:<actionId>`, scheduled at each new revision (asks.ts `deliver`). It sends beside the scheduler, which runs one
 * task at a time, and stays due as its own backstop until what it showed is the latest.
 */
export const slackCard: TaskHandler = async (task, ctx) => {
  const actionId = task.id.slice(SLACK_CARD_KIND.length + 1)
  const { tries } = task.payload as { tries: number }
  if (tries >= TRIES_MAX) {
    console.error({ event: 'slack_card_dropped', actionId })
    return { done: true }
  }
  const at = (dueAtMs: number, n: number) => ctx.scheduler.schedule({ id: task.id, kind: SLACK_CARD_KIND, dueAtMs, payload: { tries: n } })
  if (sending.has(actionId)) {
    at(Date.now() + 1000, tries)
    return { done: true }
  }
  sending.add(actionId)
  at(Date.now() + POST_AGAIN_MS, tries + 1)
  const mine = ctx.sql.exec<{ gen: number }>('SELECT gen FROM due_tasks WHERE id = ?', task.id).one().gen
  // A new revision schedules this task again while it sends; that one stands.
  const stillMine = () => ctx.sql.exec('SELECT 1 FROM due_tasks WHERE id = ? AND gen = ?', task.id, mine).toArray().length > 0
  const d: CardDeps = { db: ctx.env.DB, store: openStores(ctx.env).slack, bot: slackBotOf(ctx.env, `slack-card-${actionId}`), now: Date.now }
  ctx.waitUntil(showCard(d, actionId).then(
    () => { if (stillMine()) ctx.scheduler.cancel(task.id) },
    (err: unknown) => {
      console.error({ event: 'slack_card_failed', actionId, error: safeError(err) })
      if (!stillMine()) return
      if (err instanceof Refused) ctx.scheduler.cancel(task.id)
      else at(Date.now() + (err instanceof TryAgain && err.code === 'busy' ? POST_AGAIN_MS : Math.min(500 * 2 ** tries, 5 * 60_000)), tries + 1)
    },
  ).finally(() => sending.delete(actionId)))
  return { done: true }
}
