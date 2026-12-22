// What the agent reads of a whole fix once any of it ran: each step's outcome in the words a single action has, then what
// it may offer again. The same words in the answer a waiting turn gets (egress/actions.ts) and in the one resume turn.
import type { StepRow } from '../outbox/group/read.ts'
import { stepLapsed, stepPart } from '../outbox/group/card.ts'
import type { StoredCard } from '../outbox/card.ts'
import { MEMBERS_APPROVE_OPERATION } from '../permissions/members-approve.ts'
import { BY_NUMBER, failedForAgent, partToAgent } from '../outbox/words.ts'
import { outcome } from './outcome.ts'

type Step = Pick<StepRow, 'id' | 'group_step' | 'state' | 'done' | 'kind' | 'operation' | 'card_json' | 'result_json' | 'error_code' | 'lapsed_reason' | 'parts' | 'unclear'>

const stored = (s: Step) => (s.result_json === null ? {} : JSON.parse(s.result_json) as { ref?: string; result?: unknown; toolError?: unknown })
const titleOf = (s: Step): string => (JSON.parse(s.card_json) as StoredCard).title

function stepWords(s: Step): string {
  const part = stepPart(s, BY_NUMBER)
  if (part !== null) return `Step ${s.group_step}, "${titleOf(s)}", was only partly done. ${partToAgent(part)}`
  const said = stored(s)
  const why = s.state === 'failed' ? failedForAgent(s.result_json) : null
  const lapsed = stepLapsed(s)
  // A step no one stopped by name (a person took the whole card back, say) still only didn't run.
  const words = s.state === 'withdrawn' || s.state === 'approved' ? `didn't run, so nothing of it went out${lapsed === undefined ? '' : ` (${lapsed})`}`
    : outcome(s.state, said.ref ?? null, said.toolError === true, why === null && s.state === 'failed' ? s.error_code : null)
  return `Step ${s.group_step}, "${titleOf(s)}", ${words}.${why === null ? '' : ` ${why}`}`
}

/** Each step's outcome and what to do next. `cardId`: the id `approval_get` takes for a connected tool's own answers; null when this run can't read it. */
export function stepsWords(steps: readonly Step[], cardId: string | null): string {
  const answered = cardId !== null && steps.some(s => s.operation === MEMBERS_APPROVE_OPERATION && s.state === 'sent' && typeof stored(s).result === 'string')
  const has = (f: (s: Step) => boolean) => steps.some(f)
  const allDone = steps.every(s => s.done === 1)
  return [
    ...steps.map(stepWords),
    ...(answered ? [`What each connected tool answered is in approval_get (approval_id: ${cardId}): read it before you tell the person what came back.`] : []),
    ...(allDone ? ['Every step is done.'] : ["Don't tell the person the whole fix is done."]),
    ...(has(s => s.state === 'withdrawn') ? ["The steps that didn't run were never tried. If they're still right as things stand now, ask for them again together on one new card; leave out any that needed a step that isn't done."] : []),
    ...(has(s => s.unclear === 1) ? ['Never ask again for a step that may have gone out: a person was asked to check it.'] : []),
    ...(!allDone && has(s => s.state === 'sent' || s.state === 'failed') ? ["Don't ask again for a step that went out or failed, unless its own reason above says how."] : []),
  ].join(' ')
}
