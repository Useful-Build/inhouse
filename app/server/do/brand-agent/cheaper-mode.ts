// The cheaper mode a `cap_reached` failure may name, so its words never suggest a model that isn't there.
// Only a person's chat turn has a picker (a routine's turn is the system member's, a job's turn runs on by itself), and
// only a turn on another mode can switch. The cheapest mode is the last one. It's named only if, when the turn started,
// the brand had it on and on a weaker model than the turn's (`cheaper_on`): an Admin can give any mode any model.
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { MODES } from '../../../shared/modes.ts'

export function cheaperMode(t: { picker_id: string; owner_id: string; job_id: string | null; cheaper_on: number }): string | null {
  if (t.cheaper_on !== 1) return null
  if (t.owner_id === SYSTEM_MEMBER_ID || t.job_id !== null) return null
  const at = MODES.findIndex(m => m.id === t.picker_id)
  return at === -1 || at === MODES.length - 1 ? null : MODES.at(-1)!.label
}
