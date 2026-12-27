import { describe, expect, it } from 'vitest'
import { WATCH_EXEMPT, WATCH_SERVED, watchRoute } from './watch'

describe('the real target\'s P4 parts', () => {
  it('no method is both served and exempt', () => {
    for (const m of Object.keys(WATCH_EXEMPT)) expect(WATCH_SERVED as readonly string[], `${m} is not both served and exempt`).not.toContain(m)
  })
  it('leaves a setting\'s toggle and every other method to index.ts', () => {
    expect(watchRoute('setToggle', ['m:learn', true])).toBeNull()
    expect(watchRoute('setSetting', ['k', 'v'])).toBeNull()
    expect(watchRoute('pause', [])).toBeNull()
  })
})
