// S-45 round 1: the cheaper mode a `cap_reached` failure may name, so its words never suggest a model that isn't there.
// Only a person's chat turn has a picker (a routine's turn is the system member's, a job's turn runs on by itself), and
// only a turn on a model the catalogue has something cheaper than can switch. The catalogue is strongest first, so the
// cheapest mode is its last entry.
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { CATALOG } from '../../model/catalog.ts'

export function cheaperMode(t: { picker_id: string; owner_id: string; job_id: string | null }): string | null {
  if (t.owner_id === SYSTEM_MEMBER_ID || t.job_id !== null) return null
  const at = CATALOG.findIndex(m => m.id === t.picker_id)
  return at === -1 || at === CATALOG.length - 1 ? null : CATALOG.at(-1)!.label
}
