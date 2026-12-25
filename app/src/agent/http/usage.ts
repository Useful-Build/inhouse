// The real client's usage read (route 42, `GET /api/usage?month`): what the snapshot's `usage` and `usageMonths` come
// from. The client reads this month on start and after a turn settles, an earlier one when the Usage page picks it. No
// retries: a failure is the `AgentError` the transport throws.
import type { UsageData } from '../types'
import type { Transport } from './transport'

/** One month's usage (`YYYY-MM`; this month in the brand's zone when omitted). */
export function readUsage(transport: Transport, month?: string): Promise<UsageData> {
  return transport.call({ method: 'GET', path: month === undefined ? '/api/usage' : `/api/usage?month=${encodeURIComponent(month)}`, schema: 'usage' })
}
