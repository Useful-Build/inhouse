// Route 166 (Stage 1 M4-B for the Inhouse team, M4-X for an Admin; N42): a key, or a hand-registered app's id and
// secret. Write-only. M4-R2 landed the row; until M4-B fills this file it answers `not_built` (kit.ts), reading nothing.
import { notBuilt } from './kit.ts'

/** Route 166, `PUT /api/tools/connections/:id/credential`. */
export const setConnectionCredential = notBuilt
