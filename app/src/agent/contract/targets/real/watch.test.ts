import { describe, expect, it } from 'vitest'
import { WATCH_EXEMPT, WATCH_ONLY_ON_WATCH_BUILD, WATCH_SERVED, watchRoute } from './watch'

describe('the real target\'s P4 parts', () => {
  it('serves exactly these methods besides the Library five (literal)', () => {
    expect([...WATCH_SERVED]).toEqual(['listNotifications', 'setAside'])
    expect(Object.keys(WATCH_EXEMPT)).toEqual(['markNoticesRead', 'deleteFiles', 'restoreFiles', 'runRoutine', 'deleteRoutine', 'restoreRoutine'])
    for (const why of Object.values(WATCH_EXEMPT)) expect(why.length).toBeGreaterThan(20)
    expect([...WATCH_ONLY_ON_WATCH_BUILD]).toEqual(['setAside'])
    for (const m of Object.keys(WATCH_EXEMPT)) expect(WATCH_SERVED as readonly string[], `${m} is not both served and exempt`).not.toContain(m)
  })
  it('leaves a setting\'s toggle and every other method to index.ts', () => {
    expect(watchRoute('setToggle', ['m:learn', true])).toBeNull()
    expect(watchRoute('setSetting', ['k', 'v'])).toBeNull()
    expect(watchRoute('pause', [])).toBeNull()
  })
})
