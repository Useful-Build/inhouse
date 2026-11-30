// Routes 183 to 187 (Stage 1 M5-W, N56): the watchlist. M5-R landed the rows; until M5-W fills this file each answers
// `not_built` (kit.ts).
import { notBuilt } from './kit.ts'

/** Route 183, `GET /api/watchlist`: scripts only for Admins and the Inhouse team under a live grant. */
export const listWatchlist = notBuilt
/** Route 184, `POST /api/watchlist/:id/accept`: by the script's hash and `ifRev`. */
export const acceptWatch = notBuilt
/** Route 185, `POST /api/watchlist/:id/decline`. */
export const declineWatch = notBuilt
/** Route 186, `PUT /api/watchlist/:id`: the name, how often, urgent, may act, on or off. */
export const updateWatch = notBuilt
/** Route 187, `DELETE /api/watchlist/:id`: a soft removal that revokes the check's background grants. */
export const removeWatch = notBuilt
