// Ways this can fail, written first: after a slow reload the sidebar's avatar, which is given the signed-in person's id, draws
// that id's first letter ("m_Wasim" is "M") until the members list is in.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData } from '../agent/types'
import { avatarName, initials } from './derive'

const EMPTY = new HttpAgent().read()
const ME = 'm_Wasim'
const member = (id: string, name: string) => ({ id, name } as AgentData['people']['members'][number])
const dataWith = (members: AgentData['people']['members']): AgentData => ({
  ...EMPTY,
  meta: { ...EMPTY.meta, currentUser: { ...EMPTY.meta.currentUser, id: ME, name: 'Wasim Jalali' } },
  people: { ...EMPTY.people, members },
})

describe('avatarName', () => {
  test('the signed-in person before the members list is in: their name, not their id', () => {
    const name = avatarName(dataWith([]), ME, 'Wasim Jalali')
    expect(name).toBe('Wasim Jalali')
    expect(initials(name)).toBe('WJ')
  })
  test('the signed-in person once the list is in: the Name setting, as before', () => {
    expect(avatarName(dataWith([member(ME, 'Wasim J.'), member('m_Dana', 'Dana Kim')]), ME, 'Wasim Jalali')).toBe('Wasim Jalali')
  })
  test('a teammate by id or name, and a label no member holds, keep the words they had', () => {
    const data = dataWith([member(ME, 'Wasim J.'), member('m_Dana', 'Dana Kim')])
    expect(avatarName(data, 'm_Dana', 'Wasim Jalali')).toBe('Dana Kim')
    expect(avatarName(data, 'Dana Kim', 'Wasim Jalali')).toBe('Dana Kim')
    expect(avatarName(data, 'Inhouse agent', 'Wasim Jalali')).toBe('Inhouse agent')
  })
})
