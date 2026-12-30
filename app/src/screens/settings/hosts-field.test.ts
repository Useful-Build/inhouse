// Which websites Inhouse may open (`t:webfetch_on` and `t:webfetch_mode` behind one choice) and the website list (`t:webfetch`, hosts one a
// line; the list itself is WebsiteList.tsx, its words and rules website-list.test.ts). Ways it could fail, written first:
//  - the choice disagrees with the server's `webFetchMode`: "Any public website" while the server reads `list` (a saved empty
//    list, the mode set to `list`, an invalid mode), or the reverse.
//  - it isn't there for an Admin, offers something the server has no answer for, or says it opens websites while the switch is off.
// The expected values are written out here.
import { describe, expect, it, vi } from 'vitest'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { webFetchMode, WEBFETCH_MODES } = await import('../../../shared/contract/settings-table')

const envWith = (mode: unknown, on?: boolean) => {
  const s = agent.getSnapshot()
  return testEnv(agent, { agent: { ...s, settings: { ...s.settings, 't:webfetch_mode': mode as string }, toggles: on === undefined ? {} : { 't:webfetch_on': on } } })
}
const reachRow = (mode: unknown, on?: boolean) => settingsPage('team-web', envWith(mode, on)).sections.flatMap(s => s.rows).find(r => r.key === 't:webfetch_on')!
const words = (mode: unknown, on?: boolean) => { const r = reachRow(mode, on); return r.labels![r.value] }

describe('the web reach row follows the fetch mode', () => {
  it('only a mode saved as `open` is any public website; every other mode, saved or not, is the list the Admins edit', () => {
    const modes = [undefined, null, 'list', 'open', 'OPEN', 'any', true, 0, ''] as const
    for (const mode of modes) for (const on of [undefined, true]) {
      const at = `${String(mode)} ${String(on)}`
      const open = webFetchMode(mode) === 'open'
      expect(open, at).toBe(mode === 'open')
      expect(words(mode, on), at).toBe(open ? 'Any public website' : 'Only websites you list')
    }
  })

  it('switched off is None, whatever mode is saved', () => {
    for (const mode of [undefined, 'list', 'open']) expect(words(mode, false), String(mode)).toBe('None')
  })

  it('offers the two modes the server knows by their saved values, and None', () => {
    const row = reachRow(undefined)
    expect(row.kind).toBe('select')
    expect([...row.options!].sort()).toEqual([...WEBFETCH_MODES, 'none'].sort())
    expect(Object.keys(row.labels!)).toEqual(row.options)
  })
})
