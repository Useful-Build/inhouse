// The web reach row ("Which websites it can read", `t:webfetch_mode`) and the website list (`t:webfetch`, hosts one a line; the list
// itself is WebsiteList.tsx, its words and rules website-list.test.ts). Ways it could fail, written first:
//  - the row disagrees with the server's `webFetchMode`: "Any public website" while the server reads `list` (a saved empty
//    list, the mode set to `list`, an invalid mode), or the reverse.
//  - the row isn't there for an Admin, or saves something other than a mode value.
// The expected values are written out here.
import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { webFetchMode, WEBFETCH_MODES } = await import('../../../shared/contract/settings-table')
type Env = Parameters<typeof settingsPage>[1]

const noop = () => {}
const envWith = (mode: unknown): Env => ({
  agent: { ...agent.getSnapshot(), settings: { ...agent.getSnapshot().settings, 't:webfetch_mode': mode as string } }, data: agent.read(), spent: agent.read().usage.total, phone: false,
  openPop: noop, openSettings: noop, newChat: noop, goSkills: noop, togglePause: noop,
  theme: 'system', setTheme: noop, toast: noop, forget: noop, download: noop, setRole: noop,
  me: agent.me(), invite: noop, removeMember: noop, product: true, loadingMore: false, loadMore: noop, exportFromServer: null, exportDataFromServer: null,
  notify: { status: 'idle', list: null, available: null, pickerError: null, pickerLoading: false, truncated: false, canEdit: false, busy: false, add: noop, remove: noop, setAlerts: noop, setSummary: noop, retry: noop },
})
const agentPage = (mode: unknown) => settingsPage('team-agent', envWith(mode))
const reachRow = (mode: unknown) => agentPage(mode).sections.flatMap(s => s.rows).find(r => r.key === 't:webfetch_mode')!

describe('the web reach row follows the fetch mode', () => {
  it('only a mode saved as `open` is any public website; every other mode, saved or not, is the list the Admins edit', () => {
    const modes = [undefined, null, 'list', 'open', 'OPEN', 'any', true, 0, ''] as const
    for (const mode of modes) {
      const at = String(mode)
      const open = webFetchMode(mode) === 'open'
      expect(open, at).toBe(mode === 'open')
      const row = reachRow(mode)
      expect(row.labels![row.value], at).toBe(open ? 'Any public website' : 'Only the listed websites')
      const section = agentPage(mode).sections.find(s => s.websites)!
      expect(section.websites!.open, at).toBe(open)
    }
  })

  it('offers exactly the two modes the server knows, by their saved values, and a plain Read web pages switch beside it', () => {
    const row = reachRow(undefined)
    expect(row.kind).toBe('select')
    expect(row.options).toEqual([...WEBFETCH_MODES])
    expect(Object.keys(row.labels!)).toEqual([...WEBFETCH_MODES])
    expect(Object.values(row.labels!)).toEqual(['Only the listed websites', 'Any public website'])
    const read = agentPage('open').sections.flatMap(s => s.rows).find(r => r.key === 't:webfetch_on')!
    expect(read.desc, 'the switch no longer names a mode').not.toMatch(/any public website|websites below/i)
  })
})
