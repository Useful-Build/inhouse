// "Fix this" on a line of the morning summary (summary.ts). It starts the fix as the button on Today does: the same claim,
// so a problem has one fix wherever it was started, and the same first message. The fix gets a thread of its own in the
// channel, owned by whoever pressed. Who that is, and whether they may ask here, is settled as for a message.
import { z } from 'zod'
import { TodayItemIdSchema } from '../../shared/contract/audit.ts'
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
import { KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { first, stmt } from '../db/sql.ts'
import { openStores } from '../db/stores.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { submitSettings } from '../routines/brand.ts'
import { safeError } from '../safe-error.ts'
import { fixTurn, startStands, turnKeyOf } from '../today/fixes.ts'
import type { FixStart } from '../today/fixes.ts'
import type { WebhookContext } from '../webhooks/serve.ts'
import { inboxDeps, privately, whoIs } from './inbox.ts'
import type { InboxDeps, Spot } from './inbox.ts'
import * as words from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { must, TryAgain } from './outcome.ts'
import { mayWrite } from './room.ts'
import { once, say, takeBackWorking, WORKING } from './say.ts'
import type { SlackThread } from './store.ts'
import { FIX_BUTTON } from './summary.ts'

const id = z.string().min(1).max(100)
const PressSchema = z.object({
  type: z.literal('block_actions'), team: z.object({ id }), user: z.object({ id }), channel: z.object({ id }), container: z.object({ message_ts: id }),
  actions: z.array(z.object({ action_id: z.literal(FIX_BUTTON), value: TodayItemIdSchema })).length(1),
})
/** Where it was pressed, and by whom. */
const AtSchema = z.strictObject({ channelId: id, userId: id, ts: id })
/** A claimed fix whose first message is still to go out, as the inbox keeps it. */
export const FixSchema = z.strictObject({
  fix: z.strictObject({ id, kind: z.enum(KIND_KEYS), chatId: ChatIdSchema, atMs: z.number().int(), ownerId: MemberIdSchema }), at: AtSchema,
})
type Kept = z.infer<typeof FixSchema>
const keyOf = (f: Pick<FixStart, 'id' | 'atMs'>) => `fix:${turnKeyOf(f)}`

const spotOf = (at: z.infer<typeof AtSchema>): Spot => ({ ...at, dm: false, shared: false, threadTs: at.ts })
const nameOf = async (db: D1Database, memberId: string) => (await first<{ name: string }>(db, stmt('SELECT name FROM members WHERE id = ?', memberId)))?.name ?? 'Someone'

export interface FixPress { teamId: string; itemId: string; at: z.infer<typeof AtSchema> }
export function fixPressOf(body: unknown): FixPress | null {
  const p = PressSchema.safeParse(body)
  if (!p.success) return null
  const { team, user, channel, container, actions: [a] } = p.data
  return { teamId: team.id, itemId: a!.value, at: { channelId: channel.id, userId: user.id, ts: container.message_ts } }
}

/** The kept delivery to deal with, or null when there's nothing to start. Never throws: whoever pressed is told to press again. */
export async function takeFixPress(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, p: FixPress): Promise<string | null> {
  const d = inboxDeps(c.env, c.requestId)
  try {
    return await claimFix(c, d, p)
  } catch (err) {
    console.error({ event: 'slack_fix_failed', requestId: c.requestId, itemId: p.itemId, error: safeError(err) })
    await privately(d, spotOf(p.at), words.pressAgainText()).catch((e: unknown) => console.error({ event: 'slack_refused', requestId: c.requestId, error: safeError(e) }))
    return null
  }
}

/** The fix, claimed for whoever pressed and kept to be started. Null when there's nothing to start: they've been told, or it's a second press. */
async function claimFix(c: Pick<WebhookContext, 'env' | 'requestId' | 'nowMs'>, d: InboxDeps, p: FixPress): Promise<string | null> {
  const at = spotOf(p.at)
  const no = async (message: SlackMessage) => { await privately(d, at, message); return null }
  const { on, channels } = await d.store.setup()
  if (on === null || p.teamId !== on.teamId) return null
  const person = await whoIs(d, on, channels, at)
  if (person === null) return null
  if ((await brandAgent(c.env).getPause()).paused) return no(words.fixPausedText())
  const { today } = openStores(c.env)
  const now = await today.read(c.nowMs, person.role === 'admin', person.memberId)
  if (now.fixed?.some(f => f.cardId === p.itemId)) return no(words.fixedText())
  if (!now.items.some(i => i.id === p.itemId)) return no(words.notOnTodayText(on.origin))
  const has = now.fixes?.[p.itemId]
  if (has !== undefined && (has.state !== 'stopped' || has.by === person.memberId)) {
    if (has.by !== person.memberId) return no(has.state === 'answered' ? words.lookedText(await nameOf(d.db, has.by), on.origin) : words.takenText(await nameOf(d.db, has.by)))
    // Their own task from the app stays there: what it has read and said was never meant for a channel.
    if (has.taskId !== null && (has.state !== 'stopped' || await d.store.threadOf(has.taskId) === null)) return no(words.yourFixText(on.origin, has.taskId))
  }
  const can = now.can?.[p.itemId]
  if (can?.mode === 'needs_setup') return no(words.setupFirstText(can.step.text, on.origin))
  const by = { actorId: person.memberId, requestId: c.requestId, nowMs: c.nowMs }
  const claim = await today.startFix(p.itemId, by, f => d.store.withFix(
    keyOf(f), { fix: { ...f, ownerId: person.memberId }, at: p.at } satisfies Kept, p.at.channelId, by, f.chatId, startStands(f, person.memberId)))
  if ('refused' in claim) return no(words.notOnTodayText(on.origin))
  if ('taken' in claim) return no(words.takenText(await nameOf(d.db, claim.taken.by)))
  const key = `fix:${claim.fix.turnKey}`
  // Not kept: a click in the app came first.
  return await d.store.waits(key) ? key : no(words.yourFixText(on.origin, claim.fix.chatId))
}

/**
 * Opens the fix's thread and sends its first message. Its task was marked as one others read when it was claimed. By a later
 * try the fix may be over, or its presser may not ask here any more, so both are settled again each time.
 */
export async function takeFix(d: InboxDeps, { fix, at }: Kept): Promise<void> {
  const { on, channels } = await d.store.setup()
  if (on === null || !await stands(d, fix)) return
  const person = await whoIs(d, on, channels, spotOf(at))
  // Told by `whoIs`, or their Slack account is someone else's now.
  if (person?.memberId !== fix.ownerId) return dropFix(d, { fix, at }, null)
  const t = await openThread(d, fix)
  if (t === null) return
  if (t.channelId !== at.channelId && !await mayWrite(d, channels, t)) return dropFix(d, { fix, at }, words.fixElsewhereText(on.origin))
  const turnKey = turnKeyOf(fix), key = WORKING + turnKey
  await say(d, t, { key, turnId: null }, words.workingText(on.origin, t.chatId))
  const settings = await submitSettings(d.db)
  if ('refused' in settings) return dropFix(d, { fix, at }, words.modelOffText())
  // Set aside while Slack was answering.
  if (!await stands(d, fix)) return dropFix(d, { fix, at }, null)
  const sent = await d.agent.submitFix({ chatId: fix.chatId, input: fixTurn({ kind: fix.kind, turnKey }, settings.pickerId), by: { kind: 'person', memberId: fix.ownerId }, ...settings, requestId: d.requestId })
  if (!('refused' in sent)) return d.store.postIsFor(key, sent.turnId)
  const { reason } = sent.refused
  if (reason === 'draining') throw new TryAgain(reason)
  // Its turn went out before, on a try that stopped after it.
  if (reason !== 'key_reused') await dropFix(d, { fix, at }, reason === 'paused' ? words.fixPausedText() : reason === 'queue_full' ? words.busyText() : words.pressAgainText())
}

const stands = async (d: InboxDeps, fix: Kept['fix']): Promise<boolean> => {
  const { sql, params } = startStands(fix, fix.ownerId)
  return await first(d.db, stmt(sql, ...params)) !== null
}

/** The fix's thread, once its first message is up. Null when its task is gone. */
async function openThread(d: InboxDeps, fix: Kept['fix']): Promise<SlackThread | null> {
  const t = await d.store.threadOf(fix.chatId)
  if (t === null || t.deleted) return null
  if (!t.opening) return t
  const key = `opener:${fix.chatId}`
  await once(d, { key, chatId: fix.chatId, turnId: null }, async () =>
    must(await d.bot('post', { channelId: t.channelId, ...words.fixText(await nameOf(d.db, fix.ownerId), PROBLEM_KINDS[fix.kind].name) })).ts)
  await d.store.opened(fix.chatId, key)
  return d.store.threadOf(fix.chatId)
}

/** It didn't start: nothing is left working on it, and whoever pressed is told why, unless they know (`why` null). */
async function dropFix(d: InboxDeps, { fix, at }: Kept, why: SlackMessage | null): Promise<void> {
  const thread = await d.store.threadOf(fix.chatId)
  if (thread !== null) await takeBackWorking(d, thread, p => p.key === WORKING + turnKeyOf(fix))
  if (why !== null) await privately(d, spotOf(at), why)
}

/** Slack wouldn't take it, or it failed for too long. A click in the app may have started it all the same, so Today says. */
export async function giveUpFix(d: InboxDeps, kept: Kept): Promise<void> {
  const { on } = await d.store.setup()
  if (on !== null && await stands(d, kept.fix)) await dropFix(d, kept, words.fixElsewhereText(on.origin))
}
