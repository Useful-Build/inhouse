// The web rows' words and the website list (`t:webfetch`, hosts one a line; the list itself is WebsiteList.tsx, its words and
// rules website-list.test.ts). Ways it could fail, written first:
//  - (M3-J) the row's words disagree with the server's `webFetchMode`: "any public website" while the server reads `list`
//    (a saved empty list, the mode set to `list`, an invalid mode: #744, #745), or the reverse.
// The expected values are written out here.
import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })

describe('the web rows\' words follow the fetch mode (M3-J, A2)', () => {
  it('only a mode saved as `open` is any public website; every other mode, saved or not, is the list the Admins edit', async () => {
    const { webFetchWords } = await import('./content')
    const { webFetchMode } = await import('../../../shared/contract/settings-table')
    const modes = [undefined, null, 'list', 'open', 'OPEN', 'any', true, 0, ''] as const
    for (const mode of modes) {
      const w = webFetchWords(mode)
      const open = webFetchMode(mode) === 'open'
      const at = String(mode)
      expect(open, at).toBe(mode === 'open')
      expect(w.reach, at).toBe(webFetchMode(mode))
      // The switch's words say "any public website" exactly when the server reads it as open; never a promise that empty is open.
      expect(/any public website/.test(w.read), at).toBe(open)
      expect(/Leave empty to allow|Any public website is allowed/.test(w.read), at).toBe(false)
    }
  })

  it('the words in each case', async () => {
    const { webFetchWords } = await import('./content')
    const list = { read: 'Let your Inhouse agent open pages on the websites below. Off blocks them all.', reach: 'list' }
    // No mode (the default since A2), a reset, `list` and an invalid stored mode all read as the list.
    for (const mode of [undefined, null, 'list', 'any']) expect(webFetchWords(mode), String(mode)).toEqual(list)
    expect(webFetchWords('open')).toEqual({ read: 'Let your Inhouse agent open any public website. Off blocks them all.', reach: 'open' })
  })
})
