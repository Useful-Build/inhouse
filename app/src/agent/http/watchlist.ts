// Stage 1 M5 (M5-A; routes 183 to 187): the watchlist over HTTP. Refusing stubs, as proactive.ts's: each rejects as the route does
// until M5-W fills it (not built); M5-U2 fills the bodies here (no zod: the entry's size budget). Loads on the first call.
import type { AcceptWatchBody, UpdateWatchBody, WatchCheck, WatchlistAnswer } from '../../../shared/contract/watchlist'
import { PROACTIVE_REFUSAL } from '../../../shared/contract/error-codes'
import { AgentError } from '../types'
import type { Transport } from './transport'

const notBuilt = (): Promise<never> => Promise.reject(new AgentError('unavailable', "The watchlist isn't built yet.", { reason: PROACTIVE_REFUSAL.notBuilt }))

/** Route 183: the checks. */
export const readWatchlist = (_http: Transport): Promise<WatchlistAnswer> => notBuilt()
/** Route 184: accepts a suggestion by its script's hash. */
export const acceptWatchCheck = (_http: Transport, _id: string, _input: AcceptWatchBody): Promise<WatchCheck> => notBuilt()
/** Route 185: declines a suggestion. */
export const declineWatchCheck = (_http: Transport, _id: string, _ifRev: number): Promise<WatchCheck> => notBuilt()
/** Route 186: changes what an Admin may on a check. */
export const putWatchCheck = (_http: Transport, _id: string, _input: UpdateWatchBody): Promise<WatchCheck> => notBuilt()
/** Route 187: removes a check (soft). */
export const removeWatchCheck = (_http: Transport, _id: string, _ifRev: number): Promise<WatchCheck> => notBuilt()
