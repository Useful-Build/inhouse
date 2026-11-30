// What the Proactive mode routes share (Stage 1 M5, routes 180 to 191; section 6 of the M5 plan). M5-R lands every row
// with a handler answering `not_built`; one file per route group in this folder, each filled by its owner: settings.ts
// (180, 181) M5-S, watchlist.ts (183 to 187) M5-W, slack-channels.ts (189, 190) M5-K, reverse.ts (191) M5-V.
import { apiError } from '../../http.ts'
import type { Handler } from '../../routes.ts'

/**
 * A route M5 landed before its package (section 1): 503 `unavailable`, reason `not_built`. Nothing is read or written.
 * The matrix's rule still runs first (a refused caller gets 403, as for any route).
 */
export const notBuilt: Handler = async () => apiError('unavailable', { reason: 'not_built' })
