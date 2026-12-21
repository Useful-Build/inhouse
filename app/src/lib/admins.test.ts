import { describe, expect, test } from 'vitest'
import { adminNames, askAdmins } from './admins'

const member = (name: string, role: 'admin' | 'member', status: 'active' | 'invited' | 'removed' = 'active') => ({ name, role, status })

describe('who a Member is told to ask', () => {
  test('names the team\'s active Admins by first name, in list order', () => {
    expect(adminNames([member('Sam Mercer', 'admin'), member('Dana Kim', 'member'), member('Priya Shah', 'admin'), member('Removed Admin', 'admin', 'removed'), member('Invited Admin', 'admin', 'invited')])).toEqual(['Sam', 'Priya'])
  })

  test('one, two or more Admins read plainly, with no Oxford comma, and no Admin falls back to "an admin"', () => {
    expect(askAdmins(['Sam'])).toBe('Ask Sam.')
    expect(askAdmins(['Sam', 'Dana'])).toBe('Ask Sam or Dana.')
    expect(askAdmins(['Sam', 'Dana', 'Priya'])).toBe('Ask Sam, Dana or Priya.')
    expect(askAdmins([])).toBe('Ask an admin.')
    expect(askAdmins(['Sam', 'Dana'], 'reconnect it')).toBe('Ask Sam or Dana to reconnect it.')
    expect(askAdmins([], 'connect tools')).toBe('Ask an admin to connect tools.')
  })

  test('a long first name is cut and a big team names two Admins and "another admin", so the line stays short', () => {
    expect(askAdmins(['Bartholomew-Maximilianus-Alexander'])).toBe('Ask Bartholomew-Maximilianu….')
    expect(askAdmins(['Sam', 'Dana', 'Priya', 'Leo'], 'reconnect it')).toBe('Ask Sam, Dana or another admin to reconnect it.')
  })
})
