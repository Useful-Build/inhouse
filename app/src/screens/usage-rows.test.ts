// Usage by person. How it could break, written first: the rows sum to less than the month's total because the agent's
// own jobs have no row, or a sample month that already has the row gets a second.
import { describe, expect, test } from 'vitest'
import type { UsageData, UsageRow } from '../agent'
import { personRows } from './usage-rows'

const usd = (minor: number) => ({ minor, currency: 'USD' })
const row = (name: string, minor: number, conversations: number): UsageRow => ({ name, sub: '', spent: usd(minor), conversations })
const month = (person: UsageRow[], o: Partial<UsageData> = {}) => ({ total: usd(29_529), conversations: 1470, jobsRun: 128, breakdown: { person, job: [], model: [], tool: [] }, ...o }) as unknown as UsageData

describe('personRows', () => {
  const people = [row('Sam', 22_700, 1300), row('Priya', 667, 42)]
  test('the rows add up to the month, the agent\'s own jobs among them by cost', () => {
    const rows = personRows(month(people))
    expect(rows.map(r => r.name)).toEqual(['Sam', "Inhouse agent's own jobs", 'Priya'])
    expect(rows.reduce((n, r) => n + r.spent.minor, 0)).toBe(29_529)
    expect(rows.reduce((n, r) => n + r.conversations, 0)).toBe(1470)
  })
  test('no jobs, or a row already there, adds nothing', () => {
    expect(personRows(month(people, { jobsRun: 0 }))).toBe(people)
    const own = [...people, row("Inhouse agent's own jobs", 100, 1)]
    expect(personRows(month(own))).toBe(own)
  })
})
