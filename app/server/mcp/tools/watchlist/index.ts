// The watchlist tool (Stage 1 M5-W, N56): `watchlist_suggest`, the 23rd `inhouse` tool, as the run's person, in a person's
// chat only. It is listed and served only while the build's Proactive switch is on (`ToolDeps.watch.on()`, wired by the
// egress; server/mcp/server/index.ts leaves it out of `tools/list` and answers a call `not_available_yet` before reading the
// arguments otherwise), so no brand's model context changes while it's off.
//
// What a call does: refuses a routine's own run (`m_system`) and a background run's chat (the stored `chats.unattended`
// fact; background suggestions are deferred), caps at 20 suggestions waiting, dry-runs the script in the chat's own run scope
// with the unattended options (dry-run.ts), refuses a script that errors, passes a cap or returns the wrong shape, and then
// writes one `suggested` row (never active, never enabled), one audit line and one Admins' bell notice in fixed words
// (never the check's name, script or any model text). The Admin accepts it on the watchlist (route 184).
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { watchlistStore } from '../../../proactive/watchlist.ts'
import { PROACTIVE_QUOTAS } from '../../../../shared/contract/proactive.ts'
import { WatchDefinitionSchema } from '../../../../shared/contract/watchlist.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolHandler, ToolScope } from '../../server/tool.ts'
import { judgeDryRun } from './dry-run.ts'
import type { DryRunScope } from './dry-run.ts'

export const NEEDS_PERSON_TEXT = "A suggestion comes from a person's chat, not from a routine. Tell the person in your summary what you'd watch instead."
export const BACKGROUND_TEXT = "A background run can't suggest a check yet. Say what you'd watch in your summary, and a person can ask for it in a chat."
export const TOO_MANY_TEXT = `The watchlist already has ${PROACTIVE_QUOTAS.suggestedChecks} suggestions waiting. Tell the person: an admin can accept or decline some on the watchlist first.`
export const INACTIVE_TEXT = 'Only an active team member can suggest a check.'
export const UNAVAILABLE_TEXT = "The watchlist can't test a script right now, so nothing was suggested. Tell the person, and try again later."
export const OVER_CAP_TEXT = 'The script went over a limit while it ran (scripts an hour, calls, data read or time), so nothing was suggested. Make it read less, or wait, and suggest it again.'
export const SUGGESTED_TEXT = "Suggested it for the watchlist. It isn't running: an admin accepts it there first, and it only runs after that. Tell the person."

/** The chat's own run scope, with the person as principal (never a server scope): the dry run is theirs, narrowed. */
export const dryRunScope = (scope: ToolScope): DryRunScope => ({ kind: 'run', runId: scope.runId, principalId: scope.memberId, requestId: scope.requestId })

export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  watchlist_suggest: tool({
    input: WatchDefinitionSchema,
    async call(a, scope, deps) {
      const wiring = deps.watch
      if (!wiring || !wiring.on()) return refusal('not_available_yet', "watchlist_suggest isn't available yet: it arrives in a later release. Tell the person you can't do this yet, and offer what you can do instead.")
      if (a.name.trim() === '') return refusal('invalid_arguments', "The arguments don't fit watchlist_suggest: name: it must have a word in it. Fix it and call it again.")
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('forbidden', NEEDS_PERSON_TEXT)
      // Fail closed: a chat row that isn't there, or isn't plainly attended, is not a person's chat.
      const chat = await deps.db.prepare('SELECT unattended FROM chats WHERE id = ?').bind(scope.chatId).first<{ unattended: number }>()
      if (chat === null || chat.unattended !== 0) return refusal('forbidden', BACKGROUND_TEXT)

      const store = watchlistStore({ db: deps.db })
      // The cap first, so a full list doesn't spend a script run; the store holds it again, atomically, at the write.
      const waiting = await deps.db.prepare("SELECT count(*) AS n FROM watch_checks WHERE state = 'suggested'").first<number>('n')
      if ((waiting ?? 0) >= PROACTIVE_QUOTAS.suggestedChecks) return refusal('too_many', TOO_MANY_TEXT)

      // The unattended options: the channels an Admin listed for background reads, as a poll would be given.
      const channels = (await deps.db.prepare('SELECT channel_id FROM proactive_slack_channels WHERE removed_at_ms IS NULL ORDER BY channel_id').all<{ channel_id: string }>()).results
      const ran = await wiring.dryRun({ script: a.script, scope: dryRunScope(scope), options: { unattended: { slackChannels: channels.map(c => c.channel_id) } } })
      if (!ran.ok) {
        if (ran.why === 'script_error') return refusal('script_error', `The script failed when it ran: ${ran.detail} Fix it and suggest it again.`)
        return ran.why === 'over_cap' ? refusal('over_cap', OVER_CAP_TEXT) : refusal('unavailable', UNAVAILABLE_TEXT)
      }
      const judged = judgeDryRun(a, ran)
      if ('refused' in judged) return refusal(judged.refused, `The script ran, but it isn't a check the watchlist can poll: ${judged.detail}. Fix it and suggest it again.`)

      const made = await store.suggest({ ...a, name: a.name.trim() }, judged.tools, { actorId: scope.memberId, requestId: scope.requestId, nowMs: scope.nowMs, chatId: scope.chatId })
      if ('refused' in made) return made.refused === 'inactive' ? refusal('forbidden', INACTIVE_TEXT) : refusal('too_many', TOO_MANY_TEXT)
      return answer(SUGGESTED_TEXT, { check_id: made.ok.id, state: made.ok.state, tools: made.ok.tools })
    },
  }),
}
