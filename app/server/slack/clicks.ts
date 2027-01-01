// A press on a card in Slack (cards.ts), and the form behind Change something. Slack signed the request (webhooks.ts); who
// pressed is settled as for a message, by the account they linked, and the answer goes to the outbox exactly as the app's
// does: its rules say who may answer, and it takes a yes only for the card as it was shown. A second press finds it
// answered. Docs read 2026-12-23: https://docs.slack.dev/reference/interaction-payloads/block_actions-payload and
// https://docs.slack.dev/reference/interaction-payloads/view-interactions-payload.
import { z } from 'zod'
import { AnswerActionInputSchema } from '../../shared/contract/actions.ts'
import { cleanOwnWords, ownWords } from '../../shared/question-answers.ts'
import { answerCard } from '../api/actions.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { cardRow } from '../outbox/group/read.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { safeError } from '../safe-error.ts'
import type { WebhookContext } from '../webhooks/serve.ts'
import { slackBotOf } from './bot.ts'
import { CHANGE_FIELD, CHANGE_FORM, changeForm, postKey, SLACK_CARD_KIND, shownCard, ShownSchema, slackCardTask } from './cards.ts'
import type { Shown } from './cards.ts'
import { privately, whoIs } from './inbox.ts'
import type { Spot } from './inbox.ts'
import * as words from './messages.ts'
import { must } from './outcome.ts'

const id = z.string().min(1).max(100)
const PressSchema = z.object({
  type: z.literal('block_actions'), team: z.object({ id }), user: z.object({ id }), channel: z.object({ id }), trigger_id: z.string().max(200),
  // Slack's reference names the thread on the message, and its samples on the container too.
  container: z.object({ message_ts: id, thread_ts: id.optional() }), message: z.object({ thread_ts: id.optional() }).optional(),
  actions: z.array(z.object({ action_id: z.enum(['card_yes', 'card_no', 'card_change']), value: z.string().max(2000) })).length(1),
})
const FormSchema = z.object({
  type: z.literal('view_submission'), team: z.object({ id }), user: z.object({ id }),
  view: z.object({
    callback_id: z.literal(CHANGE_FORM), private_metadata: z.string().max(3000),
    state: z.object({ values: z.object({ [CHANGE_FIELD]: z.object({ [CHANGE_FIELD]: z.object({ value: z.string().nullable() }) }) }) }),
  }),
})
/** What the form keeps while it's open: the card as it was shown, and where. */
const KeptSchema = z.strictObject({ shown: ShownSchema, channelId: id, messageTs: id, threadTs: id })
/** Slack gives back what this app put there; anything else is no press of ours. */
const kept = <T>(schema: z.ZodType<T>, text: string): T | null => {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null
  } catch {
    return null
  }
}

interface Press { teamId: string; userId: string; channelId: string; messageTs: string; threadTs: string; shown: Shown; what: { yes: true } | { no: true; note?: string } | { form: string } }

/** A press this app made a button for, or null (a link button, which only opens a page). */
export function pressOf(body: unknown): Press | { badNote: string } | null {
  const press = PressSchema.safeParse(body)
  if (press.success) {
    const { team, user, channel, trigger_id, container, message, actions: [a] } = press.data
    const what = a!.action_id === 'card_yes' ? { yes: true as const } : a!.action_id === 'card_no' ? { no: true as const } : { form: trigger_id }
    const shown = kept(ShownSchema, a!.value)
    return shown === null ? null : { teamId: team.id, userId: user.id, channelId: channel.id, messageTs: container.message_ts, threadTs: container.thread_ts ?? message?.thread_ts ?? container.message_ts, shown, what }
  }
  const form = FormSchema.safeParse(body)
  if (!form.success) return null
  const note = ownWords(form.data.view.state.values[CHANGE_FIELD]![CHANGE_FIELD]!.value ?? '')
  if (!cleanOwnWords(note)) return { badNote: note === '' ? 'Write what should be different.' : 'That’s too long. Keep it under 1,000 characters.' }
  const card = kept(KeptSchema, form.data.view.private_metadata)
  return card === null ? null : { teamId: form.data.team.id, userId: form.data.user.id, ...card, what: { no: true, note } }
}

/** Never throws: what didn't go through leaves the card as it was, and whoever pressed is told to press again. */
export async function takePress(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, p: Press): Promise<void> {
  const stores = openStores(c.env)
  const d = { store: stores.slack, bot: slackBotOf(c.env, c.requestId) }
  const at = { channelId: p.channelId, dm: p.channelId.startsWith('D'), shared: false, userId: p.userId, ts: p.messageTs, threadTs: p.threadTs }
  try {
    await press(c, stores, d, p, at)
  } catch (err) {
    console.error({ event: 'slack_press_failed', requestId: c.requestId, actionId: p.shown.id, error: safeError(err) })
    await privately(d, at, words.pressAgainText()).catch((e: unknown) => console.error({ event: 'slack_refused', requestId: c.requestId, error: safeError(e) }))
  }
}

async function press(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, stores: Stores, d: Pick<Parameters<typeof whoIs>[0], 'bot' | 'store'>, p: Press, at: Spot): Promise<void> {
  const [{ on, channels }, row, linked] = await Promise.all([d.store.setup(), cardRow(c.env.DB, p.shown.id), d.store.personFor(p.teamId, p.userId)])
  if (on === null || p.teamId !== on.teamId || row === null) return
  const [thread, { appOnly }] = await Promise.all([d.store.threadOf(row.chat_id), shownCard(c.env.DB, row, c.nowMs)])
  if (thread === null || thread.channelId !== p.channelId || thread.threadTs !== p.threadTs) return
  // Slack takes a form only within three seconds of the press. So before it opens, only our own tables say who may answer,
  // and Slack is asked about the person and the channel after. An answer, the form's too, always waits for Slack's word.
  const person = 'form' in p.what && linked !== null ? linked : await whoIs(d, on, channels, at)
  if (person === null) return
  const notTheirs = () => privately(d, at, row.approver_kind === 'admins' ? words.adminsOnlyText() : words.notYoursText())
  if (row.approver_kind === 'admins' ? person.role !== 'admin' : row.approver !== person.memberId) return notTheirs()
  // Read again here: the button is only what was drawn, and this is what must never be answered in Slack.
  if (appOnly !== null) return privately(d, at, words.answerInAppOnlyText(on.origin, thread.chatId))
  const redraw = () => d.store.rememberPost({ key: postKey(p.shown.id), chatId: thread.chatId, turnId: row.turn_id, ts: p.messageTs }, c.nowMs)
    .then(() => brandAgent(c.env).poke({ kind: SLACK_CARD_KIND, id: slackCardTask(p.shown.id) }))
  const changed = () => redraw().then(() => privately(d, at, words.changedText()))
  // Answered already, by them or someone else: the card says so once it's drawn again, but not what became of a change they wrote.
  const over = async (r: Pick<OutboxActionRow, 'state' | 'expires_at_ms'> | null): Promise<boolean> => {
    if (r?.state === 'waiting' && r.expires_at_ms > c.nowMs) return false
    await redraw()
    if (r?.state === 'waiting') await privately(d, at, words.expiredText())
    else if ('note' in p.what) await privately(d, at, words.noteTooLateText())
    return true
  }
  if (await over(row)) return
  if (row.rev !== p.shown.rev) return changed()
  if ('form' in p.what) {
    must(await d.bot('form', { triggerId: p.what.form, view: changeForm(JSON.stringify({ shown: p.shown, channelId: p.channelId, messageTs: p.messageTs, threadTs: p.threadTs } satisfies z.infer<typeof KeptSchema>)) }))
    // Tells someone Slack no longer vouches for before they write. The form is up, so a failure here is no press to repeat.
    await whoIs(d, on, channels, at).catch((err: unknown) => console.error({ event: 'slack_form_unchecked', requestId: c.requestId, actionId: p.shown.id, error: safeError(err) }))
    return
  }
  const { shown, what } = p
  const change = await answerCard({ env: c.env, requestId: c.requestId, nowMs: c.nowMs }, stores.outbox, person, shown.id, AnswerActionInputSchema.parse({
    choice: 'yes' in what ? shown.yes : 'deny', ifRev: shown.rev, ...('no' in what && what.note !== undefined ? { changeNote: what.note } : {}),
    ...(shown.upTo === undefined ? {} : { upTo: shown.upTo, totals: { records: shown.records, units: shown.units } }), ...(shown.steps === undefined ? {} : { steps: shown.steps }),
  }))
  if ('action' in change) return
  const { code, reason, detail } = change.refused
  if (code !== 'conflict') return notTheirs()
  if (reason === 'paused') return privately(d, at, words.pausedAnswerText())
  // The card was drawn before the limit changed: drawn again, it offers only what still works.
  if (reason === 'over_limit') return redraw().then(() => privately(d, at, words.overLimitText(detail)))
  if (!(await over(await cardRow(c.env.DB, shown.id)))) return changed()
}
