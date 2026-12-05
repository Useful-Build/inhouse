// S-45 round 1: the cheaper mode a `cap_reached` failure may name, so its words never suggest a model that isn't there.
// Only a person's chat turn has a picker (a routine's turn is the system member's, a job's turn runs on by itself), and
// only a turn on a model the catalogue has something cheaper than can switch. The catalogue is strongest first, so the
// cheapest mode is its last entry. It's named only if the brand had it on when the turn started (`cheaper_on`).
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { CATALOG } from '../../model/catalog.ts'

export function cheaperMode(t: { picker_id: string; owner_id: string; job_id: string | null; cheaper_on: number }): string | null {
  if (t.cheaper_on !== 1) return null
  if (t.owner_id === SYSTEM_MEMBER_ID || t.job_id !== null) return null
  const at = CATALOG.findIndex(m => m.id === t.picker_id)
  return at === -1 || at === CATALOG.length - 1 ? null : CATALOG.at(-1)!.label
}
