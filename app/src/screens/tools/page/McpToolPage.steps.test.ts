// @vitest-environment jsdom
// The tool page's own steps for an Admin, rendered: the app a sign-in uses, Check now, its name and what it's for,
// searching Permissions and Remove. Ways it could break, written first:
//  - a Member sees the app, Replace app, Check now or the pencil; the client secret shows or stays in a field after saving;
//  - Replace app over a working login doesn't say the tool moves to Sign in again, or keeps its tools from showing;
//  - Check now says "No changes." when tools changed, or leaves the button busy after a failure;
//  - a rename saves at another revision than the one read, or a conflict reads as a plain failure;
//  - a level saved with a failed read-back leaves the next save at the old revision, or loses the saved levels;
//  - a search hides a match, a group's menu sets tools the search hid, or no results leaves no way back;
//  - Remove goes without a confirm, leaves the page before the remove answers, or leaves it on a failed one.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionTool, ConnectionToolsAnswer } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import type { Can } from './testing/mcp-tool-page'

const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), setTrusted: vi.fn(), startSignIn: vi.fn(), update: vi.fn(), check: vi.fn(), giveCredential: vi.fn(), leave: vi.fn(), retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(), remove: vi.fn(),
  draftAbout: vi.fn(),
  go: vi.fn(), newChat: vi.fn(), toast: vi.fn(), setSetting: vi.fn(),
  me: null as { name: string; can: Can; role?: string } | null,
  settings: {} as Record<string, string>,
  ui: null as { toolTab: 'permissions' | null } | null,
  details: {} as Record<string, { name: string; connection?: unknown }>,
  memo: (() => { const seen = new WeakMap<object, unknown>(); return <T>(key: object, make: () => T): T => { if (!seen.has(key)) seen.set(key, make()); return seen.get(key) as T } })(),
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me, retry: fake.retry, setToolPaused: fake.setToolPaused, disconnectTool: fake.disconnectTool,
    // Stable snapshots for the same settings and tools (useSyncExternalStore asks again on each render).
    getSnapshot: () => fake.memo(fake.settings, () => ({ settings: fake.settings })),
    read: () => fake.memo(fake.details, () => ({ tools: { details: fake.details } })),
    setSetting: fake.setSetting,
    connections: { read: fake.read, tools: fake.tools, confirmTools: fake.confirmTools, setTrusted: fake.setTrusted, startSignIn: fake.startSignIn, update: fake.update, check: fake.check, giveCredential: fake.giveCredential, remove: fake.remove, draftAbout: fake.draftAbout },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../connect/leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../plugin-trail', () => ({ useOpenedFrom: () => null }))
vi.mock('../../../state/store', () => {
  const state = {
    go: fake.go, newChat: fake.newChat, showToast: fake.toast, clearToast: vi.fn(), phone: false,
    toolTab: null as 'permissions' | null, patch: (p: { toolTab?: 'permissions' | null }) => { Object.assign(state, p) },
  }
  fake.ui = state
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { McpToolPage } = await import('./McpToolPage')
const { ADMIN, MEMBER, hash, NOW, list, detailOf, tool, snapshot, detailFor, mount, unmount, flush, show, text, button, press, openTab, permRow, group, levelSwitch, setLevel, answer, SIGNIN } = await import('./testing/mcp-tool-page')

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  sessionStorage.clear()
  for (const f of [fake.read, fake.tools, fake.confirmTools, fake.setTrusted, fake.startSignIn, fake.update, fake.check, fake.giveCredential, fake.leave, fake.retry, fake.setToolPaused, fake.disconnectTool, fake.remove, fake.go, fake.newChat, fake.toast, fake.setSetting, fake.draftAbout]) f.mockReset()
  fake.confirmTools.mockResolvedValue({ rev: 2 })
  fake.setSetting.mockResolvedValue(undefined)
  fake.settings = {}
  fake.details = {}
  fake.retry.mockResolvedValue(undefined)
  fake.read.mockResolvedValue(detailOf())
  fake.tools.mockResolvedValue(snapshot([]))
  fake.me = { name: 'Dana', role: 'admin', can: ADMIN }
  // A row's description measures its line (ToolDescription); jsdom lays nothing out, so no line is cut.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;({ host, root } = mount())
})
afterEach(() => { unmount(); vi.unstubAllGlobals() })

/** Types into a field as a person does (React reads the native value setter's change). */
const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await flush()
}
const field = (id: string) => document.body.querySelector<HTMLInputElement>(`#${id}`)!
const iconButton = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

describe('the app a sign-in uses, and when it signed in', () => {
  const SIGNED = { iso: new Date(NOW).toISOString(), ms: NOW }
  test('an Admin reads the app\'s ID (never a secret) with Replace app, and the sign-in line says when', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', clientId: 'Iv23liQ8nR2xKp7vT4mZ', signedInAt: SIGNED }))
    await show({ state: 'live' })
    expect(text()).toMatch(/SinceToday, \d{1,2}:\d{2}/)
    expect(host.querySelector('[data-client-id]')?.textContent).toBe('Iv23liQ8nR2xKp7vT4mZ')
    expect(button('Replace')).toBeDefined()
  })
  test('a sign-in through no app of ours has no App row; a sign-in from an earlier day says its day', async () => {
    const earlier = NOW - 9 * 86_400_000
    // A login server that registers Inhouse itself: no app of the team's is involved.
    fake.read.mockResolvedValue(detailOf({ state: 'live', destinations: { ...SIGNIN, registration: 'https://auth.kestreldesk.com/register' }, signedInAt: { iso: new Date(earlier).toISOString(), ms: earlier } }))
    await show({ state: 'live' })
    expect(text()).toMatch(/Since\w{3} \d{1,2}, \d{1,2}:\d{2}/)
    expect(host.querySelector('[data-client-id]')).toBeNull()
    expect(button('Replace')).toBeUndefined()
  })
  test('an app saved before the hub kept its ID: the App row says so and still offers Replace app', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'sign_in_again', signedInAt: SIGNED }))
    await show({ state: 'sign_in_again' })
    expect(host.querySelector('[data-client-id]')).toBeNull()
    expect(host.querySelector('[data-client-id-unshown]')?.textContent).toBe("Its ID isn't shown here.")
    await press('Replace')
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
  })
  test('a Member sees no app, no sign-in line and nothing to change: the connection is not read', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await show({ state: 'live' })
    expect(fake.read).not.toHaveBeenCalled()
    expect(text()).not.toContain('Since')
    expect(host.querySelector('[data-client-id]')).toBeNull()
    for (const b of ['Replace', 'Check now']) expect(button(b)).toBeUndefined()
    expect(iconButton("Edit name and what it's for")).toBeNull()
  })
  test('Replace app asks first, then saves the new ID and secret as the app: the tool moves to Sign in again and the page says so', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', clientId: 'old-app', signedInAt: SIGNED }))
    fake.giveCredential.mockResolvedValue(undefined)
    await show({ state: 'live' })
    await press('Replace')
    const dialog = document.body.querySelector('[data-replace-app]')!
    expect(dialog.textContent).toContain("Replace Kestrel Desk's app?")
    expect(dialog.textContent).toContain('Kestrel Desk stops until someone signs in with the new app. Its actions and permissions stay as they are.')
    const submit = () => [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Replace app')!
    expect(submit().disabled).toBe(true)
    await typeInto(field('replace-client-id'), ' new-app ')
    await typeInto(field('replace-client-secret'), 'new-secret')
    await act(async () => { submit().click() })
    await flush()
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'client', clientId: 'new-app', clientSecret: 'new-secret' })
    expect(fake.toast).toHaveBeenCalledWith("Kestrel Desk's app is replaced. Sign in again to use it.")
    expect(document.body.querySelector('[data-replace-app]')).toBeNull()
  })
  test('a refused app keeps the window open with why, and the secret is never left in its field', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', clientId: 'old-app' }))
    fake.giveCredential.mockRejectedValue(new AgentError('invalid', 'no'))
    await show({ state: 'live' })
    await press('Replace')
    await typeInto(field('replace-client-id'), 'new-app')
    await typeInto(field('replace-client-secret'), 'new-secret')
    const dialog = document.body.querySelector('[data-replace-app]')!
    await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Replace app')!.click() })
    await flush()
    expect(dialog.textContent).toContain("We couldn't save the app. Check its ID and secret, and try again.")
    expect(field('replace-client-secret').value).toBe('')
    expect(fake.toast).not.toHaveBeenCalled()
  })
})

describe('a row\'s details', () => {
  const facts = (row: Element) => [...row.querySelectorAll('[data-row-fact]')].map(f => [...f.children].map(x => x.textContent))
  test('name what the agent sees and what the action can be given; the full text is offered only where the server wrote more', async () => {
    const inputs = (o: object) => ({ type: 'object', properties: { ticket_id: { type: 'string' }, note: { type: 'string', ...o } } })
    fake.tools.mockResolvedValue(snapshot([
      tool('add_note', { inputSchema: inputs({}) }),
      tool('reply', { inputSchema: inputs({ description: 'Sent to the customer.' }), defHash: hash(41), confirmedHash: hash(41) }),
      // A title that says the name again adds nothing; any other words the agent reads do, wherever the server put them.
      tool('tag', { inputSchema: inputs({ title: 'Note' }), defHash: hash(42), confirmedHash: hash(42) }),
      tool('close', { inputSchema: inputs({ title: 'Note 送信' }), defHash: hash(43), confirmedHash: hash(43) }),
      tool('merge', { inputSchema: { ...inputs({}), additionalProperties: { type: 'string', description: 'Any other field.' } }, defHash: hash(44), confirmedHash: hash(44) }),
    ]))
    await show({ state: 'live' })
    await openTab('Permissions')
    for (const name of ['Add note', 'Reply', 'Tag', 'Close', 'Merge']) await act(async () => { iconButton(`Show details for ${name}`)!.click() })
    expect(facts(permRow('add_note')!)).toEqual([['Name your agent sees', 'add_note'], ['What it can be given', 'ticket_id, note']])
    expect(['add_note', 'reply', 'tag', 'close', 'merge'].map(n => [...permRow(n)!.querySelectorAll('[data-row-facts] button')].map(b => b.textContent))).toEqual([[], ['See the full text'], [], ['See the full text'], ['See the full text']])
  })
})

describe('a level while it saves', () => {
  test('its Undo saves back the mode the action had, and offers no undo of its own; a block of a change asks first', async () => {
    const reply = tool('reply', { title: 'Reply', mode: 'ask', readOnlyHint: false, class: 'write' })
    fake.tools.mockResolvedValue(snapshot([reply]))
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot([{ ...reply, mode: 'off' }]))
    await setLevel('Permission for Reply', 'Block')
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Block "Reply"?Inhouse stops doing this and nothing waiting for approval goes out.')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    await answer('Block')
    expect(fake.toast).toHaveBeenLastCalledWith('Reply is blocked.', { undo: expect.any(Function) })
    fake.tools.mockResolvedValue(snapshot([reply]))
    await act(async () => { (fake.toast.mock.lastCall![1] as { undo: () => void }).undo() }); await flush()
    expect(fake.confirmTools).toHaveBeenLastCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'reply', defHash: hash(5), mode: 'ask' }] })
    expect(fake.toast).toHaveBeenLastCalledWith('Reply asks first.', undefined)
  })
  const reads = () => snapshot([tool('list_tickets', { title: 'Read tickets' }), tool('get_customer', { title: 'Get a customer', defHash: hash(41), confirmedHash: hash(41) })])
  test('saved, then the read-back fails: the rows keep the saved levels, and Retry above them reads them in place', async () => {
    fake.tools.mockResolvedValue(reads())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for all reads', 'Block')
    const level = () => levelSwitch('Permission for all reads')!.getAttribute('data-level')
    const line = () => host.querySelector('[data-levels-unread]')
    expect([level(), line()?.getAttribute('role'), line()?.textContent]).toEqual(['blocked', 'alert', "The levels couldn't be read again, so they may be out of date.Retry"])
    // Retry fails again: the line stays. Then it reads what is stored, and the line goes.
    await press('Retry')
    expect(line()).not.toBeNull()
    fake.tools.mockResolvedValue(snapshot(reads().tools.map(t => ({ ...t, mode: 'off' as const }))))
    await press('Retry')
    expect([level(), line(), text().includes('Reload')]).toEqual(['blocked', null, false])
    warn.mockRestore()
  })
  test('a level shows at once while it saves, and goes back to how it was read when the save is refused', async () => {
    fake.tools.mockResolvedValue(reads())
    await show({ state: 'live' })
    await openTab('Permissions')
    let refuse!: (e: unknown) => void
    fake.confirmTools.mockReturnValue(new Promise((_, no) => { refuse = no }))
    let answer!: (t: ConnectionToolsAnswer) => void
    fake.tools.mockReturnValue(new Promise(yes => { answer = yes }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for all reads', 'Block')
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('blocked')
    expect(levelSwitch('Permission for Read tickets')!.getAttribute('data-level')).toBe('blocked')
    // Refused: back to the levels as read at once, before the read after it answers.
    await act(async () => { refuse(new AgentError('invalid', 'confirmed_cap')) })
    await flush()
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('allow')
    await act(async () => { answer(reads()) })
    await flush()
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('allow')
    expect(host.querySelector('[data-levels-unread]')).toBeNull()
    warn.mockRestore()
  })
  test('two saves in a row with failed reads carry the latest revision and all saved levels', async () => {
    fake.tools.mockResolvedValue(reads())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.confirmTools.mockResolvedValueOnce({ rev: 2 }).mockResolvedValueOnce({ rev: 3 }).mockResolvedValueOnce({ rev: 4 })
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const level = (label: string) => levelSwitch(label)!.getAttribute('data-level')
    await setLevel('Permission for Read tickets', 'Ask first')
    expect([level('Permission for Read tickets'), level('Permission for Get a customer'), host.querySelector('[data-levels-unread]')?.getAttribute('role')]).toEqual(['approve', 'allow', 'alert'])
    await setLevel('Permission for Get a customer', 'Block')
    expect(fake.confirmTools).toHaveBeenNthCalledWith(2, 'mcp:kestreldesk', { generation: 1, ifRev: 2, tools: [{ name: 'get_customer', defHash: hash(41), mode: 'off' }] })
    expect([level('Permission for Read tickets'), level('Permission for Get a customer')]).toEqual(['approve', 'blocked'])
    await setLevel('Permission for Read tickets', 'Block')
    expect(fake.confirmTools.mock.calls.map(c => c[1].ifRev)).toEqual([1, 2, 3])
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('blocked')
    fake.tools.mockResolvedValue(snapshot(reads().tools.map(t => ({ ...t, mode: 'off' as const }))))
    await press('Retry')
    expect([level('Permission for Read tickets'), level('Permission for Get a customer')]).toEqual(['blocked', 'blocked'])
    warn.mockRestore()
  })
  test('a refused confirm after an unread save keeps the earlier saved revision and levels', async () => {
    fake.tools.mockResolvedValue(reads())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.confirmTools.mockResolvedValueOnce({ rev: 2 }).mockRejectedValueOnce(new AgentError('conflict', 'stale')).mockResolvedValueOnce({ rev: 3 })
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for Read tickets', 'Block')
    await setLevel('Permission for Get a customer', 'Block')
    expect(fake.confirmTools.mock.calls.map(c => c[1].ifRev)).toEqual([1, 2])
    expect([levelSwitch('Permission for Read tickets')!.getAttribute('data-level'), levelSwitch('Permission for Get a customer')!.getAttribute('data-level'), host.querySelector('[data-levels-unread]')?.getAttribute('role')]).toEqual(['blocked', 'allow', 'alert'])
    await setLevel('Permission for Get a customer', 'Ask first')
    expect(fake.confirmTools).toHaveBeenLastCalledWith('mcp:kestreldesk', expect.objectContaining({ ifRev: 2, tools: [{ name: 'get_customer', defHash: hash(41), mode: 'ask' }] }))
    expect([levelSwitch('Permission for Read tickets')!.getAttribute('data-level'), levelSwitch('Permission for Get a customer')!.getAttribute('data-level')]).toEqual(['blocked', 'approve'])
    warn.mockRestore()
  })
  test('a read that arrives later replaces the revision remembered after a saved level', async () => {
    fake.tools.mockResolvedValue(reads())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.confirmTools.mockResolvedValueOnce({ rev: 2 })
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for Read tickets', 'Block')
    expect(fake.confirmTools).toHaveBeenLastCalledWith('mcp:kestreldesk', expect.objectContaining({ ifRev: 1 }))
    fake.tools.mockResolvedValue({ ...snapshot(reads().tools.map(t => ({ ...t, mode: 'off' as const }))), rev: 5 })
    await press('Retry')
    expect(host.querySelector('[data-levels-unread]')).toBeNull()
    await setLevel('Permission for Get a customer', 'Ask first')
    expect(fake.confirmTools).toHaveBeenLastCalledWith('mcp:kestreldesk', expect.objectContaining({ ifRev: 5 }))
    warn.mockRestore()
  })
})

describe('Check now', () => {
  const row = () => host.querySelector('[data-fact="Actions checked"]')
  test('an Admin checks a live tool\'s list now: the row says it\'s checking, then that nothing changed', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    let done: (v: { listed: number }) => void = () => {}
    fake.check.mockReturnValue(new Promise(r => { done = r }))
    await show({ state: 'live' })
    await press('Check now')
    expect(fake.check).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(row()!.querySelector('[role="status"]')?.textContent).toBe('Checking')
    expect(button('Check now')!.disabled).toBe(true)
    await act(async () => { done({ listed: 1 }) })
    await flush()
    expect(row()!.textContent).toContain('Just now. No changes.')
    expect(button('Check now')!.disabled).toBe(false)
    expect(fake.tools).toHaveBeenLastCalledWith('mcp:kestreldesk', { stored: true, brief: true })
  })
  test('a check that added a tool says how many, with Review to the connect dialog; updates without review open Permissions', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    fake.check.mockResolvedValue({ listed: 2 })
    await show({ state: 'live' })
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { defHash: hash(99) }), tool('close_ticket', { added: true })]))
    await press('Check now')
    expect(row()!.textContent).toContain('Just now. 2 changed.')
    await press('Review')
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    // Answered in the dialog over this page: once it closes, there's nothing left to review and the check is offered again.
    Object.assign(fake.ui!, { page: 'connect' })
    await show({ state: 'live' })
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets'), tool('close_ticket')]))
    Object.assign(fake.ui!, { page: 'tool' })
    await show({ state: 'live' })
    expect(button('Review')).toBeUndefined()
    expect(button('Check now')).toBeDefined()

    // Opened again, the row offers the check again. A hub that counts what it found is quoted.
    fake.go.mockReset()
    unmount(); ({ host, root } = mount())
    await show({ state: 'live' })
    fake.check.mockResolvedValue({ listed: 2, changes: { added: 0, addedAsk: 0, updated: 1, updatedAsk: 0, removed: 0 } })
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { defHash: hash(100) }), tool('close_ticket')]))
    await press('Check now')
    expect(row()!.textContent).toContain('Just now. 1 updated.')
    expect(button('Review')).toBeUndefined()
    await press('View')
    expect(fake.go).not.toHaveBeenCalled()
    expect(permRow('list_tickets')).not.toBeNull()
  })
  test('an open MCP connection (path none) reads the stored snapshot refreshed by check', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', path: 'none', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    fake.check.mockResolvedValue({ listed: 1 })
    await show({ state: 'live', path: 'none' })
    await press('Check now')
    expect(fake.check).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.tools).toHaveBeenLastCalledWith('mcp:kestreldesk', { stored: true, brief: true })
  })
  test('a built connector offers no Check now because its tools come from a fixed manifest', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', transport: 'connector', path: 'key', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await show({ state: 'live', path: 'key' })
    expect(button('Check now')).toBeUndefined()
  })
  test('a check after an earlier tools read failed says Just now without claiming No changes', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', list }))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'down'))
    fake.check.mockResolvedValue({ listed: 1 })
    await show({ state: 'live' })
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await press('Check now')
    expect(row()!.textContent).toContain('Just now')
    expect(row()!.textContent).not.toContain('No changes.')
  })
  test('a check the server doesn\'t answer says so, and Check now stays', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    fake.check.mockRejectedValue(new AgentError('unavailable', 'x', { reason: 'unreachable' }))
    await show({ state: 'live' })
    await press('Check now')
    expect(row()!.querySelector('[role="alert"]')?.textContent).toBe("Didn't answer")
    expect(button('Check now')).toBeDefined()
  })
  test('a paused tool, or one whose login is lost, offers no check', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'sign_in_again', list }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await show({ state: 'sign_in_again' })
    expect(text()).toContain('Actions checked')
    expect(button('Check now')).toBeUndefined()
  })
})

describe('the name and what it\'s for', () => {
  const form = () => document.body.querySelector('[data-edit-details]')
  const inForm = (name: string) => [...form()!.querySelectorAll('button')].find(b => b.textContent === name)!
  const pressInForm = async (name: string) => { await act(async () => { inForm(name).click() }); await flush() }
  test('an Admin\'s pencil opens both in a window; Save changes sends them at the revision read', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 7 }))
    fake.update.mockResolvedValue(detailOf({ state: 'live', name: 'Kestrel', about: 'Tickets' }))
    await show({ state: 'live' })
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    expect(form()!.querySelector('h2')?.textContent).toBe('Edit Kestrel Desk')
    expect(document.activeElement).toBe(field('tool-name'))
    expect(form()!.textContent).toContain('Inhouse reads this to pick the right connector.')
    await typeInto(field('tool-name'), 'Kestrel ')
    await typeInto(field('tool-about'), 'Tickets')
    await pressInForm('Save changes')
    expect(fake.update).toHaveBeenCalledWith('mcp:kestreldesk', { ifRev: 7, name: 'Kestrel', about: 'Tickets' })
    expect(fake.toast).toHaveBeenCalledWith('Changes saved.')
    expect(form()).toBeNull()
  })
  test('a name it can\'t hold holds the save and says why; Cancel keeps the old words', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live' }))
    await show({ state: 'live' })
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    await typeInto(field('tool-name'), 'Kestrel <Desk>')
    expect(inForm('Save changes').disabled).toBe(true)
    expect(form()!.querySelector('#tool-name-problem')?.textContent).toMatch(/^Start with a letter or number/)
    await pressInForm('Cancel')
    expect(fake.update).not.toHaveBeenCalled()
    expect(host.querySelector('h1')?.textContent).toBe('Kestrel Desk')
  })
  // A live tool with no line on what it's for, rendered as the Tools route does.
  const showUnsaid = async () => {
    const { detail, connection } = detailFor({ state: 'live' }, 'Kestrel Desk', '')
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: connection.id, detail, connection }))))
    await flush()
  }
  test('with no line yet, an Admin\'s Draft it opens the form with the draft in place, marked; only Save changes keeps it', async () => {
    const DRAFT = 'Helpdesk tickets: find them, reply and close them.'
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 7, about: '' }))
    fake.draftAbout.mockResolvedValue(DRAFT)
    fake.update.mockResolvedValue(detailOf({ state: 'live', about: DRAFT }))
    await showUnsaid()
    expect(host.querySelector('[data-no-about]')?.textContent).toBe("No line on what it's for yet.Draft it")
    await press('Draft it')
    expect(fake.draftAbout).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk')
    expect(fake.update).not.toHaveBeenCalled()
    expect(field('tool-about').value).toBe(DRAFT)
    expect(document.activeElement).toBe(field('tool-about'))
    expect(form()!.querySelector('#tool-about-hint')?.textContent).toBe("Drafted from Kestrel Desk's actions. Inhouse reads this to pick the right connector.")
    await pressInForm('Save changes')
    expect(fake.update).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk', { ifRev: 7, name: 'Kestrel Desk', about: DRAFT })
  })
  test('a draft that fails says so and opens nothing; Cancel on a draft saves nothing; a Member sees no Draft it', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', about: '' }))
    fake.draftAbout.mockRejectedValueOnce(new AgentError('unavailable', 'No draft.')).mockResolvedValue('Tickets.')
    await showUnsaid()
    await press('Draft it')
    expect(fake.toast).toHaveBeenCalledWith("We couldn't draft it. Try again, or write it yourself.", { icon: 'info', tier: 'error' })
    expect(form()).toBeNull()
    await press('Draft it')
    await pressInForm('Cancel')
    expect(fake.update).not.toHaveBeenCalled()
    expect(button('Draft it')).toBeDefined()
    fake.me = { name: 'Max', can: MEMBER }
    await showUnsaid()
    expect(host.querySelector('[data-no-about]')).toBeNull()
  })
  test('a draft answered after the Admin moved on to the pencil is dropped: it never reopens the form or replaces their words', async () => {
    const later = () => { let resolve!: (v: string) => void; let reject!: (e: unknown) => void; const promise = new Promise<string>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 7, about: '' }))
    fake.update.mockResolvedValue(detailOf({ state: 'live', about: 'Tickets' }))
    await showUnsaid()
    // Cancelled by hand while drafting: the late draft opens nothing.
    const first = later()
    fake.draftAbout.mockReturnValueOnce(first.promise)
    await press('Draft it')
    expect(text()).toContain('Drafting')
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    expect(text()).not.toContain('Drafting')
    await pressInForm('Cancel')
    await act(async () => { first.resolve('Stale draft.') })
    await flush()
    expect(form()).toBeNull()
    expect(button('Draft it')!.disabled).toBe(false)
    // Typing their own words while drafting: the late draft leaves them be, and Save keeps them.
    const second = later()
    fake.draftAbout.mockReturnValueOnce(second.promise)
    await press('Draft it')
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    await typeInto(field('tool-about'), 'Tickets')
    await act(async () => { second.resolve('Stale draft.') })
    await flush()
    expect(field('tool-about').value).toBe('Tickets')
    expect(document.activeElement).toBe(field('tool-name'))
    expect(form()!.querySelector('#tool-about-hint')?.textContent).not.toContain('Drafted from')
    await pressInForm('Save changes')
    expect(fake.update).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk', { ifRev: 7, name: 'Kestrel Desk', about: 'Tickets' })
    // Left again while drafting: a late failure says nothing.
    const third = later()
    fake.draftAbout.mockReturnValueOnce(third.promise)
    await press('Draft it')
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    await pressInForm('Cancel')
    await act(async () => { third.reject(new AgentError('unavailable', 'No draft.')) })
    await flush()
    expect(fake.toast).not.toHaveBeenCalledWith("We couldn't draft it. Try again, or write it yourself.", expect.anything())
    expect(form()).toBeNull()
  })
  test('a stale revision says someone changed it, reads the connection again and keeps the form', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live' }))
    fake.update.mockRejectedValue(new AgentError('conflict', 'stale'))
    await show({ state: 'live' })
    await act(async () => { iconButton("Edit name and what it's for")!.click() })
    await flush()
    await typeInto(field('tool-name'), 'Kestrel')
    const reads = fake.read.mock.calls.length
    await pressInForm('Save changes')
    expect(form()!.querySelector('[role="alert"]')?.textContent).toBe('Someone changed this connector meanwhile. Check it and save again.')
    expect(fake.read.mock.calls.length).toBeGreaterThan(reads)
    expect(fake.toast).not.toHaveBeenCalled()
  })
})

describe('searching Permissions', () => {
  const many = () => snapshot([
    tool('get_campaigns', { title: 'Get campaigns', description: 'Lists your email and SMS campaigns.' }),
    tool('get_coupons', { title: 'Get coupons', description: 'Lists your coupons.', defHash: hash(41), confirmedHash: hash(41) }),
    ...Array.from({ length: 5 }, (_, i) => tool(`w_${i}`, { mode: 'ask', readOnlyHint: false, class: 'write', title: i < 2 ? `Send campaign ${i}` : `Write ${i}`, defHash: hash(90 + i), confirmedHash: hash(90 + i) })),
    ...Array.from({ length: 14 }, (_, i) => tool(`r_${i}`, { title: `Read ${i}`, defHash: hash(120 + i), confirmedHash: hash(120 + i) })),
  ])
  const search = () => host.querySelector<HTMLInputElement>('[data-permission-search] input')!
  const names = (kind: string) => [...(group(kind)?.querySelectorAll('[data-permission]') ?? [])].map(r => r.getAttribute('data-permission'))
  test('a short list has no search: it\'s read at a glance', async () => {
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets'), tool('get_customer'), tool('close_ticket', { mode: 'ask', readOnlyHint: false, class: 'write' })]))
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-permission-search]')).toBeNull()
  })
  test('the matches show in their groups with a count, words marked; a group\'s menu sets only its matches and says so', async () => {
    fake.tools.mockResolvedValue(many())
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(search().placeholder).toBe('Search 21 actions')
    await typeInto(search(), 'CAMPAIGN')
    expect(host.querySelector('[data-search-count]')?.textContent).toBe('3 of 21 actions')
    expect(names('read')).toEqual(['get_campaigns'])
    expect(names('write')).toEqual(['w_0', 'w_1'])
    expect(group('write')!.querySelector('h2')?.textContent).toBe('Changes 2 of 5')
    expect([...permRow('get_campaigns')!.querySelectorAll('mark')].map(m => m.textContent)).toEqual(['campaign', 'campaign'])
    expect(group('write')!.querySelector('[data-search-scope]')?.textContent).toBe('Sets the 2 matching changes only. The other 3 stay as they are.')
    const said = levelSwitch('Permission for matching changes')!.getAttribute('aria-describedby')!
    expect(document.getElementById(said)?.textContent).toBe('Sets the 2 matching changes only. The other 3 stay as they are.')
    await setLevel('Permission for matching changes', 'Block')
    await answer('Block')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'w_0', defHash: hash(90), mode: 'off' }, { name: 'w_1', defHash: hash(91), mode: 'off' }] })
  })
  test("the search counts what the tab counts, and finds a left-out action apart from them", async () => {
    const s = many()
    fake.tools.mockResolvedValue({ ...s, tools: [...s.tools, tool('get_campaign_old', { title: 'Old campaign', hidden: 'gone', defHash: hash(300), confirmedHash: hash(300) })] })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(search().placeholder).toBe('Search 21 actions')
    await typeInto(search(), 'campaign')
    expect(host.querySelector('[data-search-count]')?.textContent).toBe('3 of 21 actions and 1 left out')
    expect(group('not-used')!.textContent).toContain('Left out 1')
  })
  test('actions the server added after connecting are explained once, and a list with none says nothing', async () => {
    fake.tools.mockResolvedValue(many())
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')).toBeNull()
    unmount(); ({ host, root } = mount())
    const s = many()
    fake.tools.mockResolvedValue({ ...s, tools: s.tools.map((t, i) => (i < 2 ? { ...t, added: true, mode: 'ask' as const, class: 'write' as const } : t)) })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')?.textContent).toBe('2 actions are new since Kestrel Desk was connected. Inhouse asks first, even to read, until an admin changes them.')
  })
  // Connected with one read; since then the server added two reads, a write, one with no mark, and one that spends.
  const renamed = () => {
    const late = (name: string, n: number, o: Partial<ConnectionTool> = {}) => tool(name, { mode: 'ask', class: 'write', start: 'read', added: true, defHash: hash(n), confirmedHash: hash(n), ...o })
    return snapshot([
      tool('list_teams'), late('list_issues', 51), late('get_issue', 52), late('save_issue', 53, { readOnlyHint: false, start: 'ask' }),
      late('sync_issues', 54, { readOnlyHint: null, start: 'ask' }), late('render_issue', 55, { spends: true }),
    ])
  }
  const question = () => document.body.querySelector('[role="dialog"]')
  test('the new actions that only read are named in one question and allowed in one save, never a write or one that spends; Cancel sends nothing', async () => {
    fake.tools.mockResolvedValue(renamed())
    await show({ state: 'live' })
    await openTab('Permissions')
    await press('Allow the 2 that only read')
    expect(question()!.querySelector('h2')!.textContent).toBe('Always allow 2 actions that only read?')
    expect([...question()!.querySelectorAll('[data-named-action]')].map(e => e.textContent)).toEqual(['List issues', 'Get issue'])
    await answer('Cancel')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    await press('Allow the 2 that only read')
    const s = renamed()
    fake.tools.mockResolvedValue({ ...s, rev: 2, tools: s.tools.map(t => (['list_issues', 'get_issue'].includes(t.name) ? { ...t, mode: 'read' as const, class: 'read' as const, added: false } : t)) })
    await answer('Always allow')
    expect(fake.confirmTools.mock.calls).toEqual([['mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [
      { name: 'list_issues', defHash: hash(51), mode: 'read' }, { name: 'get_issue', defHash: hash(52), mode: 'read' },
    ] }]])
    expect(question()).toBeNull()
    expect(fake.toast).toHaveBeenLastCalledWith('2 actions are always allowed.', expect.anything())
    expect([...group('read')!.querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))).toEqual(['list_teams', 'list_issues', 'get_issue'])
    expect(host.querySelector('[data-allow-new-reads]')).toBeNull()
    expect(host.querySelector('[data-added-note]')?.textContent).toContain('3 actions are new')
  })
  test('late reads an Admin left or set back at Ask first are offered again, beside why; one on Block or Always allow is not', async () => {
    const s = renamed()
    // No longer marked new: a review was confirmed as it stood, or the Reads were set back to Ask first.
    const set = (name: string) => (name === 'list_teams' ? {} : { added: false, ...(name === 'get_issue' ? { mode: 'off' as const } : {}) })
    const tools = s.tools.map(t => ({ ...t, ...set(t.name) }))
    fake.tools.mockResolvedValue({ ...s, tools: [...tools, tool('get_team', { mode: 'write', class: 'write' }), tool('get_user', { mode: 'ask' })] })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')?.textContent).toBe('1 action only reads but asks first. Kestrel Desk added it after it was connected.')
    await press('Allow the one that only reads')
    await answer('Always allow')
    expect(fake.confirmTools.mock.calls.map(c => c[1].tools)).toEqual([[{ name: 'list_issues', defHash: hash(51), mode: 'read' }]])
    unmount(); ({ host, root } = mount())
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')).toBeNull()
  })
  test('Always allow on all changes names the actions that can change things first, then the ones the server says only read', async () => {
    fake.tools.mockResolvedValue(renamed())
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for all changes', 'Always allow')
    expect(question()!.querySelector('h2')!.textContent).toBe('Always allow 2 actions that can change things and 2 actions that only read?')
    expect([...question()!.querySelectorAll('[role="list"]')].map(l => [l.getAttribute('aria-label'), [...l.querySelectorAll('[role="listitem"]')].map(i => i.textContent)])).toEqual([
      ['Can change things', ['Save issue', 'Sync issues']], ['Kestrel Desk says these only read', ['List issues', 'Get issue']],
    ])
    expect(fake.confirmTools).not.toHaveBeenCalled()
  })
  test('nothing offers to allow the new reads to a Member, or where a review classed the actions', async () => {
    fake.tools.mockResolvedValue({ ...renamed(), manifest: true })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')).not.toBeNull()
    expect(host.querySelector('[data-allow-new-reads]')).toBeNull()
    unmount(); ({ host, root } = mount())
    fake.me = { name: 'Max', can: MEMBER }
    fake.tools.mockResolvedValue(renamed())
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-added-note]')).not.toBeNull()
    expect(host.querySelector('[data-allow-new-reads]')).toBeNull()
  })
  test('no match says so with Clear search, which brings every tool back', async () => {
    fake.tools.mockResolvedValue(many())
    await show({ state: 'live' })
    await openTab('Permissions')
    await typeInto(search(), 'campagin')
    expect(host.querySelector('[data-permission-empty]')?.textContent).toBe('No actions match "campagin"')
    expect(group('read')).toBeNull()
    await act(async () => { iconButton('Clear search')!.click() })
    await flush()
    expect(search().value).toBe('')
    expect(names('read').slice(0, 2)).toEqual(['get_campaigns', 'get_coupons'])
    expect(document.activeElement).toBe(search())
  })
  test('a list past LAZY_PAST rows lets the browser skip the rows off screen; a shorter one draws every row', async () => {
    const { LAZY_PAST } = await import('./Permissions')
    const reads = Array.from({ length: LAZY_PAST + 1 }, (_, i) => tool(`r_${String(i).padStart(3, '0')}`, { defHash: hash(200 + i), confirmedHash: hash(200 + i) }))
    fake.tools.mockResolvedValue(snapshot(reads))
    await show({ state: 'live' })
    await openTab('Permissions')
    await press(`Show all ${LAZY_PAST + 1}`)
    const rows = [...group('read')!.querySelectorAll('[data-permission]')]
    expect(rows).toHaveLength(LAZY_PAST + 1)
    expect(rows.every(r => r.classList.contains('skip-offscreen'))).toBe(true)
    await typeInto(search(), 'r_00')
    expect([...group('read')!.querySelectorAll('[data-permission]')].some(r => r.classList.contains('skip-offscreen'))).toBe(false)
  })
})

describe('Remove', () => {
  test('Remove asks first, says it is on its way, and goes back to Tools only once the tool is removed; a failed remove keeps the page', async () => {
    const confirmRemove = async () => {
      await press(/^Remove /)
      const confirm = [...document.body.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find(b => b.textContent === 'Remove') as HTMLButtonElement
      expect(fake.remove, 'nothing is removed before the confirm').not.toHaveBeenCalled()
      await act(async () => { confirm.click() }); await flush()
    }
    await show({ state: 'live' })
    let settle!: (r: { revoked: boolean }) => void
    fake.remove.mockReturnValueOnce(new Promise(r => { settle = r }))
    await confirmRemove()
    expect(fake.remove).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(button('Removing')?.disabled).toBe(true)
    expect(button('Disconnect')?.disabled).toBe(true)
    expect(button('Pause access')?.disabled).toBe(true)
    expect(fake.go, 'the page stays while the remove is out').not.toHaveBeenCalled()
    await act(async () => { settle({ revoked: true }) }); await flush()
    expect(fake.go).toHaveBeenCalledWith('apps')
    expect(fake.toast).toHaveBeenCalledWith('Kestrel Desk is removed.', undefined)

    // The app leaves the page once removed (Tools keys it by tool): a fresh page for the failure.
    for (const f of [fake.remove, fake.go, fake.toast]) f.mockReset()
    unmount(); ({ host, root } = mount())
    await show({ id: 'mcp:larkdesk', state: 'live' }, { name: 'Larkdesk' })
    fake.remove.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await confirmRemove()
    expect(fake.remove).toHaveBeenCalledWith('mcp:larkdesk')
    // A refusal is told by the agent's own notice: the page stays, and Remove can be pressed again.
    expect(fake.go).not.toHaveBeenCalled()
    expect(fake.toast).not.toHaveBeenCalled()
    expect(host.querySelector('[data-mcp-tool="mcp:larkdesk"]')).not.toBeNull()
    expect(button(/^Remove /)?.disabled).toBe(false)
  })
})

test('a sign-in that also goes to another host opens the connect dialog, which names it, from Sign in again and Sign in to alike', async () => {
  const destinations = { ...SIGNIN, token: 'https://tokens.example.net/token' }
  for (const [state, action] of [['waiting_signin', 'Continue'], ['sign_in_again', 'Sign in again']] as const) {
    fake.go.mockClear()
    fake.read.mockResolvedValue(detailOf({ state, destinations }))
    await show({ state })
    await press(action)
    expect(fake.go, action).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
  }
  expect(fake.startSignIn).not.toHaveBeenCalled()
  expect(fake.toast).not.toHaveBeenCalled()
})

test('a connected tool that needs one more permission signs in again: at once, or in the connect dialog when another host is to be named', async () => {
  const { takeSignInAgain } = await import('../connect/pending')
  takeSignInAgain('')
  fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
  fake.read.mockResolvedValue(detailOf({ state: 'live' }))
  await show({ state: 'live', stepUp: true })
  await press('Sign in again to allow more')
  expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
  expect(fake.go).not.toHaveBeenCalled()
  expect(takeSignInAgain('kestreldesk')).toBe(false)
  unmount(); ({ host, root } = mount())
  fake.leave.mockClear()
  fake.read.mockResolvedValue(detailOf({ state: 'live', destinations: { ...SIGNIN, token: 'https://tokens.example.net/token' } }))
  await show({ state: 'live', stepUp: true })
  await press('Sign in again to allow more')
  expect(fake.leave).not.toHaveBeenCalled()
  expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
  expect(takeSignInAgain('kestreldesk')).toBe(true)
})

describe('switching tabs', () => {
  test('the fade is inside the panel: a closing panel whose own animation changed would stay on screen above the next', async () => {
    await show({ state: 'live' })
    await openTab('Permissions')
    const panels = [...document.querySelectorAll('[role="tabpanel"]')]
    expect(panels.map(p => p.getAttribute('class'))).toEqual([null, null])
    expect(document.querySelector('[role="tabpanel"] > .animate-plugin-fade')).not.toBeNull()
  })
})
