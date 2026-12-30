// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { CAN_KEYS } from '../../../shared/contract/keys'
import { EXACT_ROWS, settingRow } from '../../../shared/contract/settings-table'
import type { Can } from '../../agent/types'
import type { Row } from './content'
import { allowance, mayEditNotify, pageResources, showsRemove } from './allowance'
import { settingsTabs } from './menu'
import { nowIs } from './now-is'

const model = (on: boolean): Row['mode'] => ({ id: 'fable', isDefault: false, switchKey: 'tm:fable:on', on })
const row = (r: Partial<Row>): Row => ({ title: 't', desc: '', kind: 'select', value: '', ...r })
const canOf = (on: readonly string[]): Can => Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can
const KEYS = ['g:name', 'g:tz', 's:cap', 'm:ask', 't:webfetch_mode', 'l:daily', 'd:chats', 'tm:fable:effort', 'a:0']

describe('allowance', () => {
  test.prop([fc.constantFrom(...KEYS), fc.subarray([...CAN_KEYS])])('a control is allowed exactly when its scope key is', (key, on) => {
    const can = canOf(on)
    const scope = settingRow(key)!.scope
    const want = scope === 'personal' ? true : scope === 'brand' ? can.editBrandSettings : can.editTechnical
    expect(allowance(row({ key }), can)).toBe(want)
  })
  test.prop([fc.subarray([...CAN_KEYS])])('a row naming a key follows that key, whatever its setting says', on => {
    const can = canOf(on)
    for (const k of CAN_KEYS) expect(allowance(row({ key: 'p:m_x', can: k }), can)).toBe(can[k])
  })
  test.prop([fc.boolean(), fc.boolean()])('a model row: its switch and its effort both follow technical, whether the model is on or off', (tech, on) => {
    const a = allowance(row({ kind: 'mode', key: 'tm:fable:effort', mode: model(on) }), canOf(tech ? ['editTechnical'] : []))
    expect(a).toBe(tech)
  })
  test('an image model row follows brand settings, by its switch when it has no quality to set', () => {
    const mode = { id: 'flux', isDefault: false, switchKey: 'im:flux:on', on: true }
    expect(allowance(row({ kind: 'mode', mode }), canOf(['editBrandSettings']), true)).toBe(true)
    expect(allowance(row({ kind: 'mode', mode }), canOf(['editTechnical']), true)).toBe(false)
  })
  test('an Admin (editTechnical) gets the switch and the effort picker on a model, on or off', () => {
    for (const on of [true, false]) {
      const a = allowance(row({ kind: 'mode', key: 'tm:fable:effort', mode: model(on) }), canOf(['editTechnical', 'editBrandSettings', 'invite']), true)
      expect(a, String(on)).toBe(true)
    }
  })
  const PERSONAL = Object.keys(EXACT_ROWS).filter(k => EXACT_ROWS[k].scope === 'personal')
  test.prop([fc.constantFrom(...PERSONAL), fc.subarray([...CAN_KEYS]), fc.constantFrom('select', 'text', 'toggle') as fc.Arbitrary<Row['kind']>])(
    'a person gets a control on any personal key, whatever `can` says', (key, on, kind) => {
      expect(allowance(row({ key, kind }), canOf(on), true)).toBe(true)
    },
  )
  test.prop([fc.subarray([...CAN_KEYS])])('the photo row: the upload is a person\'s', on => {
    expect(allowance(row({ kind: 'photo' }), canOf(on), true)).toBe(true)
  })
  test('without me() the demo takes nothing away, and the product allows nothing', () => {
    expect(allowance(row({ key: 'stage' }), undefined)).toBe(true)
    expect(allowance(row({ key: 'stage' }), undefined, true)).toBe(false)
  })
})

describe('nowIs', () => {
  test.prop([fc.string({ minLength: 1 })])('names a text value as it is', v => { expect(nowIs({ key: 'k', value: v })).toBe(v) })
  test('names the default, a switch and a role', () => {
    expect(nowIs({ value: null })).toBe('the default')
    expect(nowIs({ value: true })).toBe('on')
    expect(nowIs({ role: 'admin', name: 'X' })).toBe('Admin')
    expect(nowIs({ id: 'x' })).toBeNull()
  })
})

describe('pageResources: the pages that read memory', () => {
  test('both Memory pages name memory, so each re-reads it when it opens', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    const { agent } = await import('../../agent')
    const { useUi } = await import('../../state/store')
    const { Memory } = await import('../Memory')
    const { TooltipProvider } = await import('@/components/ui/tooltip')
    const read = vi.spyOn(agent, 'refreshMemory').mockResolvedValue(undefined)
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(Memory))))
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => useUi.setState({ memoryOf: 'you' }))
    expect(read).toHaveBeenCalledTimes(2)
    act(() => root.unmount())
    // Memory has no part in Settings any more, so no page there reads it.
    for (const tab of settingsTabs) expect(pageResources(tab)).not.toContain('memory')
  })
})

// Who edits the Slack notice channels and who sees a channel's Remove follow `me().can`, never a
// role name. Each `can` set is generated, and the expected value is read from that set alone.
describe('the Slack notice gates', () => {
  const go = () => {}
  const channel = row({ kind: 'value', remove: { label: 'Remove #a', title: 't', text: 'x', action: 'Remove', go, can: 'editBrandSettings' } })
  const member = row({ kind: 'select', remove: { label: 'Remove Pat', title: 't', text: 'x', action: 'Remove', go } })
  test.prop([fc.subarray([...CAN_KEYS])])('editing and a channel Remove need editBrandSettings; a member Remove needs remove', on => {
    const can = canOf(on)
    expect(mayEditNotify(can)).toBe(on.includes('editBrandSettings'))
    expect(showsRemove(channel, can)).toBe(on.includes('editBrandSettings'))
    expect(showsRemove(member, can)).toBe(on.includes('remove'))
  })
  test.prop([fc.subarray([...CAN_KEYS])])('nothing to remove shows no Remove; no me() yet edits nothing', on => {
    expect(showsRemove(row({}), canOf(on))).toBe(false)
    expect(mayEditNotify(undefined)).toBe(false)
  })
})
