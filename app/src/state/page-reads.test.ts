import { describe, expect, it, vi } from 'vitest'
import { readOnOpen } from './page-reads'
import type { Page } from './store-types'

const PAGES: Page[] = ['today', 'library', 'chats', 'approvals', 'routines', 'activity', 'apps', 'app', 'connect', 'skills', 'skill', 'memory', 'usage', 'results', 'settings']

describe('opening a page', () => {
  it('reads that page\'s own list and nothing else', () => {
    const refresh = vi.fn()
    readOnOpen('activity', refresh)
    expect(refresh.mock.calls).toEqual([['activity']])
  })

  it('never reads the bell: the store holds it and reads it on its live notice and on a reconnect', () => {
    for (const page of PAGES) {
      const refresh = vi.fn()
      readOnOpen(page, refresh)
      expect(refresh.mock.calls.flat(), page).not.toContain('notifications')
    }
  })

  it('reads nothing on a page with no list of the agent\'s work', () => {
    const refresh = vi.fn()
    readOnOpen('settings', refresh)
    expect(refresh).not.toHaveBeenCalled()
  })
})
