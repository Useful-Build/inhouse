// The `check_back` tool: after the agent started a job in a connected tool (an image, a video) and waited for it once,
// it asks for this chat to be opened again in 1 to 10 minutes, tells the person when it'll look again and ends its
// reply. The turn's BrandAgent owns the rules (do/brand-agent/check-back.ts: one per chat, three in a row, never from a
// routine's run or a long job's step); this handler only carries the call there and puts the answer in words the
// model can act on. Every refusal says what to tell the person, since a refused check-back still leaves them waiting.
import { z } from 'zod'
import { CHECK_BACK_CHAIN_MAX, CHECK_BACK_MAX_MINUTES, CHECK_BACK_MIN_MINUTES, CHECK_BACK_NOTE_MAX } from '../../../do/brand-agent/check-back.ts'
import type { CheckBackAnswer } from '../../../do/brand-agent/check-back.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { ToolHandler, ToolResult } from '../../server/tool.ts'

export const CheckBackInputSchema = z.strictObject({
  minutes: z.number().int().min(CHECK_BACK_MIN_MINUTES).max(CHECK_BACK_MAX_MINUTES)
    .describe(`How long until you look again, in whole minutes, ${CHECK_BACK_MIN_MINUTES} to ${CHECK_BACK_MAX_MINUTES}. Use what the tool said the job takes; a still image is usually ready in 1 or 2.`),
  note: z.string().trim().min(1).max(CHECK_BACK_NOTE_MAX)
    .describe(`A note to yourself for then, at most ${CHECK_BACK_NOTE_MAX} characters: what the job is, its id, and the tool to read its status with.`),
})

const minutesWord = (n: number): string => (n === 1 ? '1 minute' : `${n} minutes`)

const STILL_RUNNING = 'Tell the person plainly that the job is still running and that they can ask you to check again.'
export const CAP_TEXT =
  `No check-back was set: that was the last of ${CHECK_BACK_CHAIN_MAX} in a row. ${STILL_RUNNING} Don't wait or read its status again in this reply.`
export const ROUTINE_TEXT =
  "No check-back was set: a routine's run can't come back later. Say in your summary what was started and that it was still running when the run ended."
export const JOB_TEXT =
  "No check-back was set: this long task carries on by itself. Read the job's status again in a later step."
export const MESSAGE_TEXT =
  "No check-back was set: the person has sent a new message, and it's answered next. End this reply now. In that reply, read the job's status once and set the check-back there if it still isn't done."
export const NOT_LIVE_TEXT = `No check-back was set: this reply has already ended. ${STILL_RUNNING}`
export const OFF_TEXT = `No check-back was set: check-backs aren't available right now. ${STILL_RUNNING}`

/** The BrandAgent's answer in the model's words. `nowMs`: the call's clock, for how long a waiting one still has. */
export function checkBackResult(a: CheckBackAnswer, nowMs: number): ToolResult {
  if (a.set) {
    const minutes = Math.max(1, Math.round((a.dueAtMs - nowMs) / 60_000))
    const next = a.left === 0
      ? "It's the last one in a row: if the job still isn't done then, you'll say so plainly."
      : `If the job still isn't done then, you can set ${a.left === 1 ? 'one more' : `${a.left} more`}.`
    return answer(
      `Check-back ${a.n} of ${CHECK_BACK_CHAIN_MAX} is set: this chat opens again by itself in about ${minutesWord(minutes)}. ${next} `
      + "If the person writes here before then, this check-back is cancelled: in that reply, also read the job's status once, and set a new check-back if it still isn't done. "
      + "Now tell the person in one short sentence when you'll look again, and end your reply. Don't read the job's status again in this reply.",
      { set: true, due_at: new Date(a.dueAtMs).toISOString(), minutes, check_back: a.n, left: a.left })
  }
  switch (a.why) {
    case 'pending': {
      const minutes = Math.max(1, Math.round((a.dueAtMs - nowMs) / 60_000))
      return refusal('already_set',
        `A check-back is already set for this chat, in about ${minutesWord(minutes)}. Only one waits at a time, and it covers every job you started here. `
        + "Tell the person when you'll look again, and end your reply.")
    }
    case 'cap': return refusal('cap_reached', CAP_TEXT)
    case 'routine': return refusal('not_in_routine', ROUTINE_TEXT)
    case 'job': return refusal('not_in_job', JOB_TEXT)
    case 'message': return refusal('message_first', MESSAGE_TEXT)
    case 'turn_not_live': return refusal('turn_ended', NOT_LIVE_TEXT)
    case 'off': return refusal('unavailable', OFF_TEXT)
  }
}

export const checkBack: ToolHandler = tool({
  input: CheckBackInputSchema,
  async call(args, scope, deps) {
    if (!deps.checkBack) return refusal('unavailable', OFF_TEXT)
    return checkBackResult(await deps.checkBack(scope, { minutes: args.minutes, note: args.note }), scope.nowMs)
  },
})
