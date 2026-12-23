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
import { cardRow } from '../outbox/group/read.ts'
import { safeError } from '../safe-error.ts'
import type { WebhookContext } from '../webhooks/serve.ts'
import { slackBotOf } from './bot.ts'
import { CHANGE_FIELD, CHANGE_FORM, changeForm, shownCard, ShownSchema } from './cards.ts'
import type { Shown } from './cards.ts'
import { privately, whoIs } from './inbox.ts'
import type { Spot } from './inbox.ts'
import * as words from './messages.ts'
import { must } from './outcome.ts'

const id = z.string().min(1).max(100)
const PressSchema = z.object({
  type: z.literal('block_actions'), team: z.object({ id }), user: z.object({ id }), channel: z.object({ id }), trigger_id: z.string().max(200),
  container: z.object({ message_ts: id }),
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
const KeptSchema = z.strictObject({ shown: ShownSchema, channelId: id, messageTs: id })

interface Press { teamId: string; userId: string; channelId: string; messageTs: string; shown: Shown; what: { yes: true } | { no: true; note?: string } | { form: string } }

/** A press this app made a button for, or null (a link button, which only opens a page). */
export function pressOf(body: unknown): Press | { emptyNote: true } | null {
  const press = PressSchema.safeParse(body)
  if (press.success) {
    const { team, user, channel, trigger_id, container, actions: [a] } = press.data
    const what = a!.action_id === 'card_yes' ? { yes: true as const } : a!.action_id === 'card_no' ? { no: true as const } : { form: trigger_id }
    return { teamId: team.id, userId: user.id, channelId: channel.id, messageTs: container.message_ts, shown: ShownSchema.parse(JSON.parse(a!.value)), what }
  }
  const form = FormSchema.safeParse(body)
  if (!form.success) return null
  const note = ownWords(form.data.view.state.values[CHANGE_FIELD]![CHANGE_FIELD]!.value ?? '')
  if (!cleanOwnWords(note)) return { emptyNote: true }
  const { shown, channelId, messageTs } = KeptSchema.parse(JSON.parse(form.data.view.private_metadata))
  return { teamId: form.data.team.id, userId: form.data.user.id, channelId, messageTs, shown, what: { no: true, note } }
}

/** Never throws: what didn't go through leaves the card as it was, and whoever pressed is told to press again. */
export async function takePress(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, p: Press): Promise<void> {
  const stores = openStores(c.env)
  const d = { store: stores.slack, bot: slackBotOf(c.env, c.requestId) }
  const at = { channelId: p.channelId, dm: p.channelId.startsWith('D'), shared: false, userId: p.userId, ts: p.messageTs, threadTs: p.messageTs }
  try {
    await press(c, stores, d, p, at)
  } catch (err) {
    console.error({ event: 'slack_press_failed', requestId: c.requestId, actionId: p.shown.id, error: safeError(err) })
    await privately(d, at, words.pressAgainText()).catch((e: unknown) => console.error({ event: 'slack_refused', requestId: c.requestId, error: safeError(e) }))
  }
}

async function press(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, stores: Stores, d: Pick<Parameters<typeof whoIs>[0], 'bot' | 'store'>, p: Press, at: Spot): Promise<void> {
  const [{ on, channels }, row] = await Promise.all([d.store.setup(), cardRow(c.env.DB, p.shown.id)])
  const thread = row === null ? null : await d.store.threadOf(row.chat_id)
  if (on === null || p.teamId !== on.teamId || row === null || thread === null || thread.channelId !== p.channelId) return
  const here: Spot = { ...at, threadTs: thread.threadTs }
  const person = await whoIs(d, on, channels, here)
  if (person === null) return
  const notTheirs = () => privately(d, here, row.approver_kind === 'admins' ? words.adminsOnlyText() : words.notYoursText())
  if (row.approver_kind === 'admins' ? person.role !== 'admin' : row.approver !== person.memberId) return notTheirs()
  // Read again here: the button is only what was drawn, and this is what must never be answered in Slack.
  if ((await shownCard(c.env.DB, row, c.nowMs)).appOnly !== null) return privately(d, here, words.answerInAppOnlyText(on.origin, thread.chatId))
  if ('form' in p.what) {
    must(await d.bot('form', { triggerId: p.what.form, view: changeForm(JSON.stringify({ shown: p.shown, channelId: p.channelId, messageTs: p.messageTs })) }))
    return
  }
  const { shown, what } = p
  const change = await answerCard({ env: c.env, requestId: c.requestId, nowMs: c.nowMs }, stores.outbox, person, shown.id, AnswerActionInputSchema.parse({
    choice: 'yes' in what ? shown.yes : 'deny', ifRev: shown.rev, ...('no' in what && what.note !== undefined ? { changeNote: what.note } : {}),
    ...(shown.upTo === undefined ? {} : { upTo: shown.upTo, totals: { records: shown.records, units: shown.units } }), ...(shown.steps === undefined ? {} : { steps: shown.steps }),
  }))
  if ('action' in change) return
  const { code, reason } = change.refused
  if (code !== 'conflict') return notTheirs()
  if (reason === 'paused') return privately(d, here, words.pausedAnswerText())
  if (reason === 'over_limit') return privately(d, here, words.overLimitText())
  // Answered already, by them or someone else: the card says so itself.
  if ((await cardRow(c.env.DB, shown.id))?.state === 'waiting') return privately(d, here, words.changedText())
}
