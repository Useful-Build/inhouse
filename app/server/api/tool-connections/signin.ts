// Route 165 (Stage 1 M4-X with M4-O1a, N40): start a sign-in on a connection that waits for one. The Inhouse team, and
// an Admin where the connection allows it. M4-R2 landed the row; until M4-X fills this file it answers `not_built`
// (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 165, `POST /api/tools/connections/:id/signin/start`. */
export const startConnectionSignIn = notBuilt
