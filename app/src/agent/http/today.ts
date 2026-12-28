// Today over HTTP (routes 57, 58 and 179): what the morning check found, setting an item aside and starting its fix. Plain request
// builders (no zod here: the entry's size budget); the transport parses every answer through the shared schema, and the
// client (client.ts) makes the set-aside optimistic, with its revisions and rollback.
import type { StartFixResult, TodayAnswer, TodayAside, TodayAsideReason } from '../../../shared/contract/today'
import type { Contract, Transport } from './transport'

/** Route 57: the cards to show (set aside ones left out) and the records of every card of the shown run. */
export const readToday = (http: Transport): Promise<TodayAnswer> => http.call({ method: 'GET', path: '/api/today', schema: 'today' })

/** Route 58: a snooze, a dismissal, a done or an Undo (`null`), against the record's rev (0: none yet). Answers the record. */
export const putAside = (http: Transport, k: Contract, id: string, reason: TodayAsideReason | null, ifRev: number, asked = false, why?: string, rule?: string): Promise<TodayAside> =>
  http.call({ method: 'PUT', path: `/api/today/${encodeURIComponent(id)}/aside`, schema: 'todayAside', json: k.BODIES.todayAside.parse({ reason, ifRev, ...(asked ? { asked } : {}), ...(why === undefined ? {} : { why }), ...(rule === undefined ? {} : { rule }) }) })

/** Route 179: the person's own task for the card's fix, new or already open. Someone else on it: `conflict`, with their fix as `current`. */
export const postFix = (http: Transport, k: Contract, id: string, model: string): Promise<StartFixResult> =>
  http.call({ method: 'POST', path: `/api/today/${encodeURIComponent(id)}/fix`, schema: 'startFix', json: k.BODIES.startFix.parse({ model }) })
