// @vitest-environment jsdom
// The composer's tools menu: the tools that need attention, under the tools read now (tools-attention.ts and
// ToolsAttention.tsx). Ways it could break, written first:
//  1. a paused, signed-out, key-refused or unanswering tool is left out, or a live one or one still being connected is in;
//  2. the reason isn't plain or loses the day the sign-in expired; a lost login reads Resume, which wouldn't bring it back;
//  3. a Member sees an Admin's button the server would refuse them, or isn't told who can fix it;
//  4. an Admin's Resume doesn't resume the tool, or Reconnect doesn't open its page;
//  5. the trigger's words say "1 need attention";
//  6. a key that stopped working starts a sign-in, which is always refused for one, instead of asking for a new key;
//  7. a built-in tool offers Reconnect where the client can't sign one in, or nobody is told who can.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentData, Instant, ToolDetail, ToolsData } from '../agent/types'
import type { ToolConnectionDetail } from '../../shared/contract/tools'
import { SUPPORT_LINE } from '../../shared/support-contact'
import { NO_TODAY_SCENE } from '../../shared/today-cards'
import type { Ctx } from '../state/derive'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { askOf, attentionLabel, pausedWhy, toolsNeedingAttention, type AttentionTool } from './tools-attention'
import { ToolsAttention } from './ToolsAttention'

const fake = vi.hoisted(() => ({ paused: vi.fn(async () => undefined), connect: vi.fn(async () => ({ authorizeUrl: '/tools/klaviyo?connected=1' })), go: vi.fn(), startSignIn: vi.fn(), toasts: [] as string[] }))
vi.mock('../agent', () => ({
  agent: { setToolPaused: fake.paused, connectTool: fake.connect, connections: { startSignIn: fake.startSignIn, read: async (id: string) => ({ id, slug: id.slice('mcp:'.length), state: 'needs_key', path: 'key' }) }, subscribe: () => () => undefined, me: () => null },
  connectionIconSrc: (id: string, hash: string) => `/icons/${id}/${hash}`,
}))
vi.mock('../state/store', () => {
  const ui = { go: fake.go, showToast: (t: string) => { fake.toasts.push(t); return 1 } }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui) }
})

const SINCE: Instant = { iso: '2026-12-12T15:00:00.000Z', ms: Date.parse('2026-12-12T15:00:00.000Z') }
const tool = (name: string, extra: Partial<ToolDetail> = {}): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', ...extra })
const byAddress = (slug: string, name: string, state: ToolConnectionDetail['state'], paused = false): [string, ToolDetail] =>
  [`mcp:${slug}`, tool(name, { accountId: `mcp:${slug}`, paused, connection: { id: `mcp:${slug}`, state, path: 'signin', trusted: true, changed: 0 } })]

/** Only what the rules read: the tool lists and the agent's pauses. */
const ctxOf = (tools: Partial<ToolsData>, toolPaused: Record<string, boolean> = {}): Ctx => ({
  S: 1,
  agent: { toolPaused } as Ctx['agent'],
  data: { status: 'ready', todayScene: NO_TODAY_SCENE, tools: { connected: [], connection: {}, details: {}, beingConnected: [], ...tools }, people: { members: [{ id: 'm_sam', name: 'Sam Mercer', role: 'admin', status: 'active' }] } } as unknown as AgentData,
})

describe('which tools need attention, and why (failures 1 and 2)', () => {
  const ctx = ctxOf({
    connected: ['shopify', 'gorgias', 'klaviyo', 'stripe', 'slack'],
    connection: { gorgias: { status: 'disconnected', since: SINCE }, slack: { status: 'disconnected', since: SINCE } },
    details: Object.fromEntries([
      ['shopify', tool('Shopify')], ['gorgias', tool('Gorgias')], ['klaviyo', tool('Klaviyo')], ['stripe', tool('Stripe', { progress: true })], ['slack', tool('Slack')],
      byAddress('notion', 'Notion', 'live'), byAddress('desk', 'Desk', 'sign_in_again'), byAddress('vault', 'Vault', 'needs_key'),
      byAddress('ledger', 'Ledger', 'unavailable'), byAddress('wiki', 'Wiki', 'live', true), byAddress('lost', 'Lost', 'sign_in_again', true),
      byAddress('new', 'New', 'waiting_signin'),
    ]),
  }, { klaviyo: true, slack: true })

  test('paused, signed out, a key refused or not answering, in the data order; live and being connected are not', () => {
    const rows = toolsNeedingAttention(ctx, true)
    expect(rows.map(r => r.key)).toEqual(['gorgias', 'klaviyo', 'slack', 'mcp:desk', 'mcp:vault', 'mcp:ledger', 'mcp:wiki', 'mcp:lost'])
  })

  test('each says why in plain words, with the day a sign-in expired when it is known', () => {
    const why = Object.fromEntries(toolsNeedingAttention(ctx, true).map(r => [r.key, [r.why, r.fix]]))
    expect(why).toEqual({
      gorgias: ['Sign-in expired Dec 12', 'reconnect'],
      klaviyo: ['Paused by an admin', 'resume'],
      // Paused and signed out: resuming alone wouldn't bring it back.
      slack: ['Sign-in expired Dec 12', 'reconnect'],
      'mcp:desk': ['Sign-in expired', 'reconnect'],
      'mcp:vault': ['Its key stopped working', 'reconnect'],
      'mcp:ledger': ['Not answering right now', null],
      'mcp:wiki': ['Paused by an admin', 'resume'],
      'mcp:lost': ['Sign-in expired', 'reconnect'],
    })
  })

  test("a built-in tool this client can't sign in offers no Reconnect, and says who can fix it (failure 7)", () => {
    const rows = toolsNeedingAttention(ctx, false)
    expect(rows.find(r => r.key === 'gorgias')).toEqual({ key: 'gorgias', name: 'Gorgias', why: `Sign-in expired Dec 12. Inhouse sets up this login. ${SUPPORT_LINE}`, fix: null })
    // A pause, and a connection of the brand's own, are still theirs to fix.
    expect(rows.find(r => r.key === 'klaviyo')?.fix).toBe('resume')
    expect(rows.find(r => r.key === 'mcp:desk')?.fix).toBe('reconnect')
  })

  test('none when every connected tool reads', () => {
    expect(toolsNeedingAttention(ctxOf({ connected: ['shopify'], details: { shopify: tool('Shopify') } }), true)).toEqual([])
  })

  test('a paused tool says who paused it and when from its pause line, and falls back when it has none', () => {
    const at: Instant = { iso: '2026-12-14T12:00:00.000Z', ms: Date.parse('2026-12-14T12:00:00.000Z') }
    const paused = ctxOf({
      connected: ['shopify', 'klaviyo'],
      details: { shopify: tool('Shopify', { pausedBy: 'm_sam', pausedAt: at }), klaviyo: tool('Klaviyo') },
    }, { shopify: true, klaviyo: true })
    expect(toolsNeedingAttention(paused, true).map(r => [r.key, r.why])).toEqual([
      ['shopify', 'Paused by Sam on Dec 14'],
      ['klaviyo', 'Paused by an admin'],
    ])
    expect(pausedWhy(undefined, paused.data)).toBe('Paused by an admin')
    // Someone who has left the team is never shortened to an initial.
    expect(pausedWhy(tool('Shopify', { pausedBy: 'm_gone', pausedAt: at }), paused.data)).toBe('Paused by an admin')
  })
})

test('the trigger counts them in words that agree (failure 5)', () => {
  expect(attentionLabel(1)).toBe('1 needs attention')
  expect(attentionLabel(2)).toBe('2 need attention')
  expect(askOf('reconnect')).toBe('Ask an admin to reconnect it.')
  expect(askOf('resume')).toBe('Ask an admin to resume it.')
  expect(askOf('reconnect', ['Sam'])).toBe('Ask Sam to reconnect it.')
  expect(askOf('reconnect', ['Sam', 'Dana'])).toBe('Ask Sam or Dana to reconnect it.')
  expect(askOf('resume', ['Sam', 'Dana', 'Priya'])).toBe('Ask Sam, Dana or Priya to resume it.')
  expect(askOf(null)).toBeNull()
})

describe('the NEEDS ATTENTION rows, by role (failures 3 and 4)', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    host = document.createElement('div'); document.body.append(host); root = createRoot(host)
    fake.paused.mockClear(); fake.connect.mockClear(); fake.go.mockClear(); fake.startSignIn.mockClear(); fake.toasts.length = 0
  })
  afterEach(() => { act(() => root.unmount()); host.remove() })

  const ROWS: AttentionTool[] = [
    { key: 'klaviyo', name: 'Klaviyo', why: 'Sign-in expired Dec 12', fix: 'reconnect' },
    { key: 'gorgias', name: 'Gorgias', why: 'Paused by an admin', fix: 'resume' },
    { key: 'mcp:ledger', name: 'Ledger', why: 'Not answering right now', fix: null },
  ]
  const detail = (k: string) => tool(ROWS.find(r => r.key === k)!.name)
  const draw = (admin: boolean, admins: readonly string[] = []) => act(() => root.render(createElement(DropdownMenu, { open: true, modal: false },
    createElement(DropdownMenuTrigger, null, 'Tools'),
    createElement(DropdownMenuContent, null, createElement(ToolsAttention, { rows: ROWS, admin, detail, admins })))))
  const row = (key: string) => document.querySelector<HTMLElement>(`[data-attention-row="${key}"]`)!

  test('a Member reads each reason and who can fix it, with no button to press', () => {
    draw(false)
    expect(document.body.textContent).toContain('NEEDS ATTENTION')
    expect(row('klaviyo').textContent).toBe('KlaviyoSign-in expired Dec 12Ask an admin to reconnect it.')
    expect(row('gorgias').textContent).toBe('GorgiasPaused by an adminAsk an admin to resume it.')
    expect(row('mcp:ledger').textContent).toBe('LedgerNot answering right now')
    expect(document.querySelectorAll('[data-attention-row][role="menuitem"]')).toHaveLength(0)
    expect(document.body.textContent).not.toMatch(/Reconnect|Resume/)
  })

  test("an Admin's row is the fix: Resume resumes the tool in place, Reconnect opens its page", async () => {
    draw(true)
    expect(row('klaviyo').getAttribute('role')).toBe('menuitem')
    expect(row('klaviyo').textContent).toBe('KlaviyoSign-in expired Dec 12Reconnect')
    expect(row('gorgias').textContent).toBe('GorgiasPaused by an adminResume')
    // Nothing to press while a tool isn't answering: no Admin can fix that from here.
    expect(row('mcp:ledger').getAttribute('role')).toBeNull()
    expect(document.body.textContent).not.toContain('Ask an admin')
    await act(async () => { row('gorgias').click() })
    expect(fake.paused).toHaveBeenCalledWith('gorgias', false)
    expect(fake.toasts).toEqual(['Your Inhouse agent can read Gorgias again.'])
    await act(async () => { row('klaviyo').click() })
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledWith('klaviyo'))
    expect(fake.toasts).toEqual(['Your Inhouse agent can read Gorgias again.', "Reconnect isn't connected in this demo."])
    expect(fake.go).not.toHaveBeenCalled()
  })

  test('a key that stopped working opens the step that takes a new one, and starts no sign-in (failure 6)', async () => {
    const [key, vault] = byAddress('vault', 'Vault', 'needs_key')
    const t: AttentionTool = { key, name: 'Vault', why: 'Its key stopped working', fix: 'reconnect' }
    act(() => root.render(createElement(DropdownMenu, { open: true, modal: false },
      createElement(DropdownMenuTrigger, null, 'Tools'),
      createElement(DropdownMenuContent, null, createElement(ToolsAttention, { rows: [t], admin: true, detail: () => ({ ...vault, connection: { ...vault.connection!, path: 'key' as const } }) })))))
    await act(async () => { row(key).click() })
    await vi.waitFor(() => expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'vault' }))
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.toasts).toEqual([])
  })

  test('a Member is told which Admins to ask', () => {
    draw(false, ['Sam', 'Dana'])
    expect(row('klaviyo').textContent).toBe('KlaviyoSign-in expired Dec 12Ask Sam or Dana to reconnect it.')
    expect(row('gorgias').textContent).toBe('GorgiasPaused by an adminAsk Sam or Dana to resume it.')
    expect(row('mcp:ledger').textContent).toBe('LedgerNot answering right now')
  })
})
