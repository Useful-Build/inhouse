// Route 191 (Stage 1 M5-V, N67): Undo after send, for a sent background `tag_add` only. Admins only. M5-R landed the
// row; until M5-V fills this file it answers `not_built` (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 191, `POST /api/actions/:id/reverse`. */
export const reverseAction = notBuilt
