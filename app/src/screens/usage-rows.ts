// The Usage page's Person rows. The server's leave out the agent's own jobs (the store check and routines), so their sum
// falls short of the month's total; the rest is one row of its own, placed by cost.
import type { UsageData, UsageRow } from '../agent'

export function personRows(usage: UsageData): UsageRow[] {
  const people = usage.breakdown.person
  const minor = usage.total.minor - people.reduce((n, r) => n + r.spent.minor, 0)
  // Each amount is rounded on its own, so only a month that ran jobs has a rest worth a row.
  if (usage.jobsRun === 0 || minor <= 0 || people.some(r => r.name === AGENT_ROW)) return people
  const row: UsageRow = {
    name: AGENT_ROW, sub: 'Store check and routines', spent: { minor, currency: usage.total.currency },
    conversations: Math.max(0, usage.conversations - people.reduce((n, r) => n + r.conversations, 0)),
  }
  const at = people.findIndex(r => r.spent.minor < minor)
  return at < 0 ? [...people, row] : [...people.slice(0, at), row, ...people.slice(at)]
}

const AGENT_ROW = "Inhouse agent's own jobs"
