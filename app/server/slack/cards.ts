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
import { all, first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import type { TaskHandler } from '../do/brand-agent/scheduler.ts'
import { storedDetail } from '../outbox/batch/rows.ts'
import { cardsOf, wentUnasked } from '../outbox/card.ts'
import type { StoredCard } from '../outbox/card.ts'
import { cardRow, stepsOfOne } from '../outbox/group/read.ts'
import { operationEntry } from '../outbox/operations/index.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { PART_SHIPPED_LINE, saysShipped } from '../../shared/order-part.ts'
import { orderNamesOf, partDoneText } from '../outbox/words.ts'
import { isStockRow, withStockNames } from '../../shared/stock-names.ts'
import { safeError } from '../safe-error.ts'
import { slackBotOf } from './bot.ts'
import { linkButton, plain, section, taskUrl } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { must, Refused, TryAgain } from './outcome.ts'
import { once, POST_AGAIN_MS } from './say.ts'
import type { SayDeps } from './say.ts'
import type { SlackThread } from './store.ts'
import { writable } from './thread.ts'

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
  return card.title.length + whatItDoes(card).join('\n').length > WORDS_MAX ? 'A long change' : null
}

type CardPart = Pick<ActionCard, 'title' | 'lines' | 'batch' | 'detail'>
/** `s` with the orders it names by id at `at` named as the store does, where that's known. `said` collects those ids. */
const withOrderNames = (s: string, at: RegExp, detail: ActionCard['detail'] | null | undefined, said = new Set<string>()): string => {
  const names = orderNamesOf(detail ?? null)
  return s.replace(at, (_, before: string, ids: string) => before + ids.replace(/\d+/g, id => {
    const name = names.get(id)
    if (name !== undefined) said.add(id)
    return name ?? id
  }))
}
// Only where our own words put an order's id: the same digits in a tag or a note stay as they are.
const IN_TITLE = /(\border )(\d+)/, IN_LINE = /^(Orders?:? )(\d+(?:, \d+)*)/
const titleOf = (c: Pick<CardPart, 'title' | 'detail'>, said?: Set<string>) => withStockNames(withOrderNames(c.title, IN_TITLE, c.detail, said), c.detail)

/** A draft order's "2 × variant 7001" as the product's name, once the store's row has it; `said` collects the row it replaced. */
const withProductNames = (line: string, detail: ActionCard['detail'] | null | undefined, said: Set<string>): string =>
  line.replace(/^(\d+) × variant (\d+)$/, (own, quantity: string, id: string) => {
    const ref = `Variant ${id}`
    const row = detail?.rows.find(r => r.ref === ref)
    if (row === undefined || (!row.notFound && row.product === undefined)) return own
    said.add(ref)
    return `${quantity} × ${row.notFound ? `${ref} (not found in the store)` : row.product}`
  })

/** Everything the card says it does, as its card in Inhouse. Never a customer's name: a channel reads this. */
function whatItDoes(card: ActionCard): string[] {
  /** What the store calls each row, but for an order `said` has by its name already. */
  const namesIn = (d: ActionCard['detail'] | null, said: ReadonlySet<string>) => (d?.rows ?? []).filter(r => !isStockRow(r) && !said.has(r.ref.replace(/^Order /, '')))
    .flatMap(r => { const name = r.notFound ? 'not found in the store' : r.order ?? (r.product !== undefined && r.ref.startsWith('Payment ') ? `${r.product}, ${r.amount}` : r.product); return name === undefined ? [] : [{ ref: r.ref.startsWith('Order ') && r.order !== undefined ? '' : r.ref, name }] })
  const listOf = (c: CardPart) => {
    const { batch } = c
    if (batch === undefined) {
      const said = new Set<string>()
      titleOf(c, said)
      const lines = c.lines.map(l => withStockNames(withOrderNames(withProductNames(l, c.detail, said), IN_LINE, c.detail, said), c.detail))
      return [...lines, ...namesIn(c.detail, said).map(n => (n.ref === '' ? n.name : `${n.ref}: ${n.name}`)), ...(c.detail?.note === undefined ? [] : [c.detail.note])]
    }
    const more = batch.itemCount - batch.firstLines.length
    const lines = batch.firstLines.map((l, i) => {
      const said = new Set<string>(), d = batch.firstDetails?.[i] ?? null
      return [withStockNames(withOrderNames(l, IN_LINE, d, said), d), ...namesIn(d, said).map(n => n.name), ...[d?.note ?? []].flat()].join(' · ')
    })
    return more > 0 ? [...lines, `And ${count(more)} more.`] : lines
  }
  return card.steps ? card.steps.items.flatMap(s => [`${s.n}. ${titleOf(s)}`, ...listOf(s).map(l => `    ${l}`)]) : listOf(card)
}

const factsOf = (card: ActionCard) => [
  [...new Set(card.steps ? card.steps.items.map(s => s.tool.label) : [card.tool.label])].join(', '),
  ...(card.records > 1 ? [`${count(card.records)} records`] : []), ...(card.reversible ? [] : ['Can’t be taken back']),
].join(' · ')

/**
 * What came of an approval, from its own rows: a list's items counted against what the yes covered, or in words the part of a
 * single change that was done. `stopped`: a person stopped the rest. Null for a change with no parts.
 */
export type Came = { done: number; inPart: number; failed: number; of: number; stopped?: boolean } | { part: string } | null
const cameText = (c: Extract<Came, { of: number }>) => {
  const left = c.of - c.done - c.inPart - c.failed
  return [`${count(c.done)} of ${count(c.of)} done.`, ...(c.inPart > 0 ? [`${count(c.inPart)} only in part.`] : []), ...(c.failed > 0 ? [`${count(c.failed)} didn’t go through.`] : []), ...(c.stopped ? ['Someone stopped the rest.'] : []), ...(left > 0 ? [`${count(left)} didn’t run.`] : [])].join(' ')
}

/** What a hold found already gone, which "Done" and a whole fix's count don't say: by step on a fix. */
function shippedLines(card: ActionCard): string[] {
  if (card.steps) return card.steps.items.filter(s => saysShipped(s.result)).map(s => `Step ${s.n}: part of it had already shipped.`)
  return card.state === 'sent' && saysShipped(card.result) ? [PART_SHIPPED_LINE] : []
}

/** Who answered it and what came of it. Null while it waits. */
export function outcomeText(card: ActionCard, who: string, came: Came): string | null {
  const said = `Approved by ${who}.`
  switch (card.state) {
    case 'waiting': return null
    case 'approved': case 'sending': return `${said} ${card.lapsed ?? 'It’s going out now.'}`
    case 'sent':
      if (card.steps) return [said, card.result ?? '', ...shippedLines(card)].join(' ').trim()
      if (card.toolError) return `${said} It didn’t work.`
      if (came !== null) return `${said} ${'part' in came ? came.part : cameText(came)}`
      return [said, card.records > 1 ? `${count(card.records)} of ${count(card.records)} done.` : 'Done.', ...shippedLines(card)].join(' ')
    case 'failed': return card.steps ? [said, card.result ?? '', ...shippedLines(card)].join(' ').trim() : `${said} ${came !== null ? 'part' in came ? came.part : cameText(came) : card.result ?? 'It didn’t go through.'}`.trim()
    // A part that's known to be done is said as that: only an outcome no one knows is unclear.
    case 'needs_check': return !card.steps && came !== null && 'part' in came ? `${said} ${came.part}`
      : [said, 'It isn’t clear whether all of it was done. Check it in Inhouse.', ...shippedLines(card)].join(' ')
    case 'denied': return card.changeNote === undefined ? `${who} said no. Nothing changed.` : `${who} asked for a change. Nothing changed yet.`
    case 'undone': case 'withdrawn': return card.lapsed ?? 'This was taken back. Nothing changed.'
    case 'expired': return card.lapsed ?? 'No one answered in 7 days. Nothing changed.'
  }
}

/** `answerable`: someone who reads this thread may answer it. */
export function cardMessage(o: { card: ActionCard; came: Came; appOnly: string | null; who: string; origin: string; chatId: string; answerable: boolean }): SlackMessage {
  const { card, appOnly } = o
  const outcome = outcomeText(card, o.who, o.came)
  const admins = card.approverKind === 'admins'
  // An Admin can’t open someone else’s task, and whoever asked sees their own cards in Approvals too.
  const page = admins ? `${o.origin}/#/approvals` : taskUrl(o.origin, o.chatId)
  const title = (appOnly ?? titleOf(card)) + (outcome === null ? '?' : '')
  const head = { type: 'header', text: { type: 'plain_text', text: title.length > 150 ? `${title.slice(0, 149)}…` : title } }
  if (outcome !== null) {
    const counted = o.came !== null && 'of' in o.came && ['sent', 'failed'].includes(card.state) ? o.came : null
    const look = counted !== null && counted.failed > 0 && counted.done + counted.failed === counted.of ? `See the ${count(counted.failed)} in Inhouse`
      : ['failed', 'needs_check'].includes(card.state) || (counted !== null && counted.done < counted.of) || (o.came !== null && 'part' in o.came) || card.toolError || shippedLines(card).length > 0 ? 'Open in Inhouse' : null
    return { text: plain(`${title}. ${outcome}`), blocks: [head, section(outcome), ...(look === null ? [] : [linkButton(look, page)])] }
  }
  // Why it can't be approved as it is, or why it's asked again: the card's own sentence, as in Inhouse.
  const why = card.lapsed === undefined ? [] : [section(card.lapsed)]
  if (appOnly !== null) {
    const text = `${appOnly} is waiting for ${admins ? 'an Admin' : 'you'}.`
    return { text: plain(text), blocks: [section(text), ...why, section('It’s approved in Inhouse, where you see the whole card.'), linkButton('Review in Inhouse', page)] }
  }
  // A header holds 150 characters; the rest of a longer title is never lost.
  const body = [...(title.length > 150 ? [title] : []), ...whatItDoes(card)]
  const shown: Shown = {
    id: card.id, rev: card.rev, yes: card.kind === 'ask' ? 'once' : 'approve',
    ...(card.batch && !card.steps ? { upTo: card.batch.itemCount, records: card.batch.totals.records, units: card.batch.totals.units } : {}),
    ...(card.steps ? { steps: card.steps.items.length } : {}),
  }
  const more = [card, ...(card.steps?.items ?? [])].some(c => c.batch !== undefined && c.batch.itemCount > c.batch.firstLines.length)
  const button = (label: string, action_id: ClickId, style?: 'primary') => ({ type: 'button', text: { type: 'plain_text', text: label }, action_id, value: JSON.stringify(shown), ...(style ? { style } : {}) })
  // Only what the card says still works. Nothing redraws a card when a limit changes, so one with no yes also opens in
  // Inhouse, where the yes is back as soon as the limit allows it.
  const yes = card.can.approve || card.can.allowOnce
  const answers = [
    ...(yes ? [button(card.steps ? `Approve all ${card.steps.items.length} steps` : 'Approve', 'card_yes', 'primary')] : []),
    ...(card.can.deny ? [button('No', 'card_no'), button('Change something', 'card_change')] : []),
    ...(more ? linkButton('See them all in Inhouse', page).elements : yes ? [] : linkButton('Open in Inhouse', page).elements),
  ]
  return {
    text: plain(title),
    blocks: [
      head, ...(body.length === 0 ? [] : [section(body.join('\n'))]), { type: 'context', elements: [{ type: 'plain_text', text: factsOf(card) }] }, ...why, ...(admins ? [section('An Admin has to approve this.')] : []),
      o.answerable ? { type: 'actions', elements: answers } : linkButton('Open in Inhouse', page),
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

async function cameOf(db: D1Database, row: OutboxActionRow): Promise<Came> {
  if (row.group_id !== null) return null
  if (row.kind !== 'batch') {
    const part = partDoneText(row.state, row.result_json, orderNamesOf(storedDetail(row.detail_json)))
    return part === null ? null : { part }
  }
  if (row.approved_upto === null) return null
  const n = { done: 0, inPart: 0, failed: 0, of: row.approved_upto, stopped: row.lapsed_reason === 'stopped' }
  const ended = await all<{ state: 'sent' | 'failed'; result_json: string | null }>(db, stmt("SELECT state, result_json FROM outbox_items WHERE action_id = ? AND state IN ('sent', 'failed')", row.id))
  for (const i of ended) n[partDoneText(i.state, i.result_json, new Map()) !== null ? 'inPart' : i.state === 'sent' ? 'done' : 'failed']++
  return n
}

/** Whoever answered it, by the name Inhouse has for them. A No is written down only in the audit log, whose newest lines are read first. */
async function whoAnswered(db: D1Database, row: OutboxActionRow): Promise<string> {
  const id = row.approved_by ?? row.change_note_by ?? (row.state !== 'denied' ? null
    : (await first<{ actor_id: string }>(db, stmt("SELECT actor_id FROM audit_log WHERE action = 'action.answered' AND json_extract(args_json, '$.actionId') = ? ORDER BY id DESC LIMIT 1", row.id)))?.actor_id)
  return id == null ? 'Someone' : (await first<{ name: string }>(db, stmt('SELECT name FROM members WHERE id = ?', id)))?.name ?? 'Someone'
}

export type CardDeps = SayDeps & { db: D1Database }
export const postKey = (actionId: string) => `action:${actionId}`

/** Shows the card as it is now: posted once while it waits, and edited in place after. It does nothing for a task that isn’t in Slack. */
export async function showCard(d: CardDeps, actionId: string): Promise<void> {
  const row = await cardRow(d.db, actionId)
  const own = row === null ? null : await d.store.threadOf(row.chat_id)
  const { on, channels } = await d.store.setup()
  if (row === null || own === null || on === null) return
  const key = postKey(row.id)
  const post = (await d.store.postsLike(own.chatId, key))[0]
  // A change nobody was asked about (it's always allowed) has no card, and a task in the trash gets no new one. One that's
  // there already is brought to its end, so no button of it is left.
  const unsent = post?.ts == null && (row.state !== 'waiting' || own.deleted)
  if (unsent && (row.state === 'waiting' || wentUnasked(row))) return
  const thread = await writable(d, channels, own)
  if (thread === null) return
  // A card may be up with its send's answer lost, its buttons still live, so look before posting another. Not only on the
  // task's own retry: a new revision starts the count again.
  const ts = post?.ts ?? await lostCard(d, thread, row.id)
  if (unsent && ts === null) return
  const { card, appOnly } = await shownCard(d.db, row, d.now())
  const message = cardMessage({ card, came: await cameOf(d.db, row), appOnly, who: await whoAnswered(d.db, row), origin: on.origin, chatId: thread.chatId, answerable: await answerable(d.db, row, thread) })
  if (ts === null) await once(d, { key, chatId: thread.chatId, turnId: row.turn_id }, async () => must(await d.bot('post', { channelId: thread.channelId, threadTs: thread.threadTs, ...message })).ts)
  else must(await d.bot('edit', { channelId: thread.channelId, ts, ...message }))
}

/** The time of the thread's message whose buttons answer `actionId`, remembered so the next change finds it. */
async function lostCard(d: CardDeps, thread: SlackThread, actionId: string): Promise<string | null> {
  const seen = must(await d.bot('thread', { channelId: thread.channelId, threadTs: thread.threadTs, beforeTs: `${Math.floor((d.now() + 60_000) / 1000)}.000000` }))
  const found = seen.messages.find(m => m.values?.some(v => v.includes(`"id":"${actionId}"`)))
  if (found === undefined) return null
  await d.store.rememberPost({ key: postKey(actionId), chatId: thread.chatId, turnId: null, ts: found.ts }, d.now())
  return found.ts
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
  // None when a press asked for it (clicks.ts).
  const tries = (task.payload as { tries: number } | null)?.tries ?? 0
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
