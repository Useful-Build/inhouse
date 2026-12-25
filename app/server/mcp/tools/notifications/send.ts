// notification_send: the agent's only way to tell people something outside the chat. Members get
// their bell in the app (never a Slack DM, never email). A post to a listed Slack channel follows the same rule as any
// Slack post (./slack-leg.ts): it goes out under a live grant (the brand's, from the admin's alerts
// mark, or the person's "Always allow") after the hold, or once a person approves its card, and is refused while the
// operation is off. The run comes from the run token's grant (the call's scope), never from the model.
import { z } from 'zod'
import { TEXT_MAX, TITLE_MAX } from '../../../../shared/notify/bound.ts'
import { LINK_KINDS } from '../../../../shared/notify/links.ts'
import { notifyAgent } from '../../../notify-slack/send.ts'
import type { AgentNoticeResult, RecipientOutcome } from '../../../notify-slack/send.ts'
import { AGENT_CAPS } from '../../../notify-slack/store.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { whoToAsk } from '../../../questions/ask.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { ToolHandler } from '../../server/tool.ts'
import { wiringOf } from './deps.ts'
import { slackLeg } from './slack-leg.ts'

const codePoints = (max: number) => (s: string) => [...s].length <= max

export const NotificationSendInput = z.strictObject({
  to: z.strictObject({
    members: z.array(z.string().min(1).max(80)).min(1).max(20).optional().describe(`Member ids: each reaches that person’s bell in the app. At most ${AGENT_CAPS.bell.run} bell notices go out per run.`),
    channels: z.array(z.string().min(1).max(81)).min(1).max(3).optional().describe('Names of Slack channels the brand’s admin listed, like "#ops-alerts".'),
    creator: z.literal(true).optional().describe('In a routine’s run only: the person who made the routine (Inhouse finds them).'),
  }).refine(t => t.members !== undefined || t.channels !== undefined || t.creator !== undefined, 'Give at least one member or channel, or the routine’s creator.'),
  title: z.string().min(1).max(TITLE_MAX * 2).refine(codePoints(TITLE_MAX), 'At most 120 characters.').describe('A short headline, at most 120 characters.'),
  text: z.string().min(1).max(TEXT_MAX * 2).refine(codePoints(TEXT_MAX), 'At most 3,000 characters.').describe('The message, at most 3,000 characters. Links are removed.'),
  format: z.enum(['message', 'report']).describe('"message" for a short note on one line, "report" to keep line breaks.'),
  link: z.strictObject({
    kind: z.enum(LINK_KINDS),
    id: z.string().min(1).max(64).optional(),
  }).optional().describe('Where "Open in Inhouse" goes: an approval, chat or routine by id, or today or activity.'),
})

const REASON: Record<string, string> = {
  // Only a bell meets these caps here: a Slack post goes through the outbox, which has its own.
  run_cap: `run_cap (${AGENT_CAPS.bell.run} bell notices per run)`,
  day_cap: `day_cap (${AGENT_CAPS.bell.day} bell notices per day)`,
  rate_limited: 'slack_unavailable',
  app_origin_missing: "app_origin_missing (the app link isn't set up: send it without `link`, and tell an admin)",
}

export const NOT_A_ROUTINE_TEXT = '`to.creator` is only for a routine\'s run. Nothing was sent.'
export const NO_CREATOR_TEXT = 'This run\'s routine has no active person as its creator, so nothing was sent, to anyone in this call. Say so in your summary.'

/** A listed channel that went to the bell instead (a repeat of a row written while the Slack legs were closed). */
const channelToBell = (r: RecipientOutcome) => r.detail === 'channel_to_bell' || r.detail === 'to_bell'

/** A post to a listed channel as the outbox answered it: a card, an approval under a grant, or where a replay's action stands. */
function actionLine(who: string, a: NonNullable<RecipientOutcome['action']>): string {
  const id = ` (approval_id: ${a.id})`
  if (!a.created) return `${who}: already asked: ${a.state}${id}`
  if (a.state === 'approved') return `${who}: approved under a standing permission: it posts to Slack now${id}`
  if (a.state === 'waiting') return `${who}: waiting for a person's OK: nothing goes to Slack until they approve it in Approvals${id}`
  return `${who}: ${a.state}${id}`
}

function lineFor(r: RecipientOutcome, listed: string[]): string {
  const who = r.kind === 'slack' || channelToBell(r) ? (r.to.startsWith('#') ? r.to : `#${r.to}`) : r.to
  const again = r.repeat ? ' (the same notice again: nothing new sent)' : ''
  if (r.action) return actionLine(who, r.action)
  if (r.refusal && channelToBell(r) && r.outcome === 'posted') return `${who}: sent to the bell (not Slack): ${r.refusal.text}${again}`
  if (r.refusal && r.outcome === 'refused') return `${who}: refused: ${r.refusal.reason} (${r.refusal.text})`
  if (r.outcome === 'unknown') return `${who}: unknown: not retried${again}`
  if (r.outcome === 'posted') return `${who}: ${channelToBell(r) ? 'sent to the bell (not Slack)' : 'sent'}${again}`
  const reason = r.detail ?? 'slack_unavailable'
  const extra = reason === 'not_listed' ? ` (listed: ${listed.length > 0 ? listed.join(', ') : 'none'})` : ''
  return `${who}: refused: ${REASON[reason] ?? reason}${extra}${again}`
}

function render(out: AgentNoticeResult) {
  const lines = out.recipients.map(r => lineFor(r, out.listed))
  if (out.changed.includes('links')) lines.push('changed: links removed')
  if (out.changed.includes('mentions')) lines.push('changed: mentions escaped')
  if (out.changed.includes('link_dropped')) lines.push('changed: link dropped (its id isn’t valid)')
  return answer(lines.join('\n'), {
    recipients: out.recipients.map(r => ({
      to: r.to, kind: r.kind, outcome: r.outcome, ...(r.detail ? { detail: r.detail } : {}), ...(r.repeat ? { repeat: true } : {}),
      ...(r.refusal && r.outcome === 'refused' ? { detail: r.refusal.reason } : {}),
      ...(r.refusal && r.outcome !== 'refused' ? { slack: r.refusal.reason } : {}),
      ...(r.action ? { approval_id: r.action.id, status: r.action.state, created: r.action.created } : {}),
    })),
    changed: out.changed,
  })
}

export const notificationSend: ToolHandler = tool({
  input: NotificationSendInput,
  async call(args, scope, deps) {
    // The routine's creator, found by the server from the run's own routine: the model never names them by id.
    let members = args.to.members
    if (args.to.creator) {
      if (scope.memberId !== SYSTEM_MEMBER_ID) return refusal('not_a_routine', NOT_A_ROUTINE_TEXT)
      const who = await whoToAsk(deps.db, SYSTEM_MEMBER_ID, scope.chatId)
      if (who.askedAs !== 'creator') return refusal('no_creator', NO_CREATOR_TEXT)
      members = [...new Set([...(members ?? []), who.askedOf])]
    }
    // The Slack leg's admission binds the call as the model sent it (`args`); the send goes to the creator found here.
    const { creator: _, ...to } = args.to
    const send = { ...args, to: { ...to, ...(members ? { members } : {}) } }
    const wiring = wiringOf(deps.notify)
    const out = await notifyAgent(
      { db: deps.db, nowMs: scope.nowMs, requestId: scope.requestId, slack: wiring ? slackLeg(wiring, deps.db, scope, args) : null },
      { memberId: scope.memberId, chatId: scope.chatId, runId: scope.runId, turnId: scope.turnId },
      send,
    )
    return render(out)
  },
})
