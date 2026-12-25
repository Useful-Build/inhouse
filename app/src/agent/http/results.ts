// Results over HTTP (route 190). Read when the page opens and when its period changes; nothing keeps it in the snapshot.
import type { ResultsAnswer } from '../../../shared/contract/results'
import type { Transport } from './transport'

/** One month (`2026-12`) or one week (`week-2026-12-14`, its Monday). */
export const readResults = (http: Transport, period: string): Promise<ResultsAnswer> =>
  http.call({ method: 'GET', path: `/api/results?period=${encodeURIComponent(period)}`, schema: 'results' })
