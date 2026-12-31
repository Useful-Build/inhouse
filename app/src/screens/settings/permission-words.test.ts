// What a permission's row says. Ways it could break: a routine grant's row doesn't name its routine, or a
// person's row names one; someone else's row doesn't start with whose it is.
import { describe, expect, test } from 'vitest'
import type { Permission } from '../../agent/types'
import { REMOVED_WORDS, askAgainWords, permissionDesc } from './permission-words'

const base: Permission = {
  id: 'pg_wordsAAAAAAAAAAAAAAAAA', rev: 1, holder: { kind: 'member', memberId: 'm_me' }, operation: 'slack.channel.post', title: 'Post messages to Slack',
  tool: { accountId: 'slack:demo', label: 'Slack' }, scope: '#ops-alerts', perDay: 50,
  limits: { perDay: 50, unitsMax: 1, unitsLabel: 'posts', effectivePerDay: 50 },
  grantedBy: 'm_me', grantedAt: { ms: 0, iso: '1970-01-01T00:00:00.000Z' }, can: { remove: true },
}
const nameOf = (id: string) => (id === 'm_other' ? 'Invented Teammate' : undefined)

describe('permissionDesc', () => {
  test("a routine grant names its routine; a person's names none", () => {
    expect(permissionDesc(base, 'm_me', nameOf)).toBe('#ops-alerts · Up to 50 posts a day, 1 at a time')
    const routine = { ...base, routine: { id: 'rt_wordsAAAAAAAAAAAAAAAAA', name: 'Weekly stock note' } }
    expect(permissionDesc(routine, 'm_me', nameOf)).toBe('#ops-alerts · Up to 50 posts a day, 1 at a time · Only in the routine “Weekly stock note”')
    expect(permissionDesc({ ...routine, holder: { kind: 'member', memberId: 'm_other' } }, 'm_me', nameOf))
      .toBe('Invented Teammate · #ops-alerts · Up to 50 posts a day, 1 at a time · Only in the routine “Weekly stock note”')
  })
})

test('removing an auto-approval never promises a card another permission would skip', () => {
  expect(REMOVED_WORDS).toContain('unless another auto-approval covers it')
  expect(askAgainWords('Post messages to Slack', 'Priya')).toBe("“Post messages to Slack” goes back to waiting for Priya's approval each time, unless another auto-approval covers it.")
})
