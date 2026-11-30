// Routes 180 and 181 (Stage 1 M5-S, N54, N55, Q12): Proactive mode's switch, budget, quiet hours and brief time. M5-R
// landed the rows; until M5-S fills this file each answers `not_built` (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 180, `GET /api/proactive`: the settings and the pool, for every role. */
export const getProactive = notBuilt
/** Route 181, `PUT /api/proactive`: an Admin sets or raises the budget; the Inhouse team switches, lowers and edits quiet hours within it. */
export const putProactive = notBuilt
