// Stage 2 A6 (decision 10): the master switch for writes in tools connected by address, on Settings > What the agent can
// do. Ways it can fail:
//  1. the row writes another key, or its switch isn't the technical `t:mcp_writes` (so an Admin could flip it);
//  2. an Admin gets a switch (only the Inhouse team writes it), or the Inhouse team gets text;
//  3. a Member's link to the page shows the row (the page shows them nothing else);
//  4. the row reads a missing or reset value as off, or a stored false as on.
import { describe, expect, it, vi } from 'vitest'
import { CAN_KEYS } from '../../../shared/contract/keys'
import { mcpWritesSwitchOn, settingRow } from '../../../shared/contract/settings-table'
import { settingLabel } from '../../../shared/contract/settings'
import type { Can, Me } from '../../agent/types'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { allowance } = await import('./allowance')
type Env = Parameters<typeof settingsPage>[1]

const noop = () => {}
const env = (product: boolean, me: Me | null): Env => ({
  agent: agent.getSnapshot(), data: agent.read(), spent: agent.read().usage.total, phone: false,
  openTeam: noop, openPop: noop, openSettings: noop, newChat: noop, goSkills: noop, togglePause: noop,
  theme: 'system', setTheme: noop, toast: noop, forget: noop, download: noop, setRole: noop, setSupport: noop,
  me, invite: noop, removeMember: noop, grantUi: product, product, showGrant: true, loadingMore: false, loadMore: noop, exportFromServer: null,
  exportDataFromServer: null,
  notify: { status: 'idle', list: null, available: null, pickerError: null, pickerLoading: false, truncated: false, canEdit: false, busy: false, add: noop, remove: noop, setAlerts: noop, retry: noop },
})
/** A signed-in viewer with these `can` keys (the server's answers for each role, server/auth/matrix.test.ts). */
const viewer = (role: Me['role'], on: readonly string[]): Me => ({
  ...agent.me()!, role, can: Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can,
})
const ADMIN = viewer('admin', ['invite', 'changeRole', 'remove', 'editBrandSettings', 'switchModel', 'grantSupport', 'viewMembers', 'viewAudit', 'exportAudit', 'approveMemory', 'exportData'])
const MEMBER = viewer('member', ['viewMembers', 'viewAudit', 'exportAudit'])
const INHOUSE = viewer('inhouse', ['invite', 'remove', 'editBrandSettings', 'editTechnical', 'switchModel', 'viewMembers'])
const rowsOf = (product: boolean, me: Me | null) => settingsPage('team-ceiling', env(product, me)).sections.flatMap(s => s.rows)

describe('the master switch row (Stage 2 A6)', () => {
  it('is one switch on the technical `t:mcp_writes`, on by default, under Connected tools (failure 1)', () => {
    for (const product of [true, false]) {
      const page = settingsPage('team-ceiling', env(product, INHOUSE))
      expect(page.sections.map(s => s.label)).toEqual(['Connected tools'])
      const [row, ...rest] = page.sections[0]!.rows
      expect(rest).toEqual([])
      expect(row).toMatchObject({ title: 'Changes in connected tools', kind: 'toggle', key: 't:mcp_writes', def: true })
      expect(row!.desc).toBe('Your Inhouse agent may ask to make changes in tools connected by address. Off: it can still read them, and nothing waiting is sent.')
    }
    expect(settingRow('t:mcp_writes')).toEqual({ scope: 'technical', rule: { t: 'bool' }, auditSafe: true })
    expect(settingLabel('t:mcp_writes')).toBe('Changes in connected tools')
  })

  it('the Inhouse team gets the switch; an Admin reads it as text (failure 2)', () => {
    const [ih] = rowsOf(true, INHOUSE)
    expect(allowance(ih!, INHOUSE.can, true, 'inhouse')).toMatchObject({ control: true, switch: true })
    const [ad] = rowsOf(true, ADMIN)
    expect(ad).toMatchObject({ key: 't:mcp_writes' })
    expect(allowance(ad!, ADMIN.can, true, 'admin')).toMatchObject({ control: false, switch: false })
  })

  it('a Member, or no one signed in yet, sees no row (failure 3)', () => {
    for (const product of [true, false]) {
      expect(rowsOf(product, MEMBER)).toEqual([])
      expect(rowsOf(product, null)).toEqual([])
    }
  })

  it('missing and reset read as on, true on, false and anything else off (failure 4)', () => {
    expect([undefined, null, true].map(mcpWritesSwitchOn)).toEqual([true, true, true])
    expect([false, 'true', 'on', 1, 0, {}, []].map(mcpWritesSwitchOn)).toEqual([false, false, false, false, false, false, false])
  })
})
