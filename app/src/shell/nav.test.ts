// The sidebar's order (the full sidebar, the rail, the drawer and the palette all read these lists).
import { describe, expect, test } from 'vitest'
import { AGENT, DAILY, PAGES } from './nav'

describe('nav order', () => {
  test('the day first, then the agent group ending in Activity', () => {
    expect(DAILY.map(n => n.label)).toEqual(['Today', 'Approvals', 'Library'])
    expect(AGENT.map(n => n.label)).toEqual(['Routines', 'Tools', 'Skills', 'Activity'])
  })
  test('the palette still lists every page once', () => {
    expect(PAGES.map(n => n.label).sort()).toEqual(['Activity', 'Approvals', 'Library', 'Results', 'Routines', 'Skills', 'Today', 'Tools', 'Usage'])
  })
})
