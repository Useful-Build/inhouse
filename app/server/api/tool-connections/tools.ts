// Routes 168 and 169 (Stage 1 M4-H, N43): a connection's stored tool snapshot, and confirming its tools. M4-R2 landed
// the rows; until M4-H fills this file each answers `not_built` (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 168, `GET /api/tools/connections/:id/tools`. */
export const listConnectionTools = notBuilt
/** Route 169, `PUT /api/tools/connections/:id/tools`. */
export const confirmConnectionTools = notBuilt
