// @vitest-environment jsdom
// The invite window over the app's real store and the demo's agent. Ways it could break, written first:
//  - it lets an Admin think Inhouse emailed the person, or doesn't say the brand's sign-in must allow them;
//  - a refusal shows twice (a toast and the window's line), or not at all once the window is closed, or says the wrong thing
//    to do, or takes another write's toast with it.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { InviteDialog } = await import('./InviteDialog')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }

let root: ReturnType<typeof createRoot>
const onClose = vi.fn()
beforeEach(async () => {
  demo!.reset(); onClose.mockReset(); useUi.setState({ toasts: [] })
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await draw(true)
})
const draw = (shown: boolean) => act(async () => root.render(createElement(TooltipProvider, null, shown && createElement(InviteDialog, { onClose }))))
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks() })

const type = (id: string, text: string) => act(async () => {
  const input = document.getElementById(id) as HTMLInputElement
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
const invite = async (name: string, email: string) => {
  await type('invite-name', name); await type('invite-email', email)
  await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent === 'Invite to team')!.click() })
}
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map(a => a.textContent)
const toasts = () => useUi.getState().toasts.map(t => t.text)

test('the window and the toast say nobody was emailed, and the window that the sign-in must allow them', async () => {
  const says = document.querySelector('[role="dialog"]')!.textContent
  expect(says).toContain("Inhouse doesn't email them")
  expect(says).toContain("Your team's sign-in (Cloudflare Access) must also allow their work email")
  await invite('Robin Lee', 'robin@example.test')
  expect(toasts()).toEqual(["Invited Robin Lee. Inhouse didn't email them, so send them the link."])
  expect(onClose).toHaveBeenCalledOnce()
})

test('the name and job title stop at the length the server takes', () => {
  expect(['invite-name', 'invite-title'].map(id => (document.getElementById(id) as HTMLInputElement).maxLength)).toEqual([80, 80])
})

test('an email already on the team is refused once, in the window', async () => {
  await agent.inviteMember({ name: 'Robin Lee', email: 'robin@example.test', role: 'member' })
  await invite('Robin Again', 'Robin@example.test')
  expect(alerts()).toEqual(['That email is already on the team.'])
  expect(toasts()).toEqual([])
  expect(onClose).not.toHaveBeenCalled()
})

const OFFLINE = "You're offline. Check your connection and try again."

test("any other refusal says the agent's own words once, and another write's toast with the same words stays", async () => {
  vi.spyOn(agent, 'inviteMember').mockImplementation(() => {
    useUi.getState().showToast(OFFLINE, { icon: 'error' })
    return Promise.reject(new AgentError('offline', OFFLINE))
  })
  await invite('Robin Lee', 'robin@example.test')
  expect(alerts()).toEqual([OFFLINE])
  expect(toasts()).toEqual([OFFLINE])
})

test('closed while the invite is on its way: a refusal shows as one toast that names them, and a success closes nothing', async () => {
  for (const refused of [true, false]) {
    useUi.setState({ toasts: [] })
    let settle!: () => void
    vi.spyOn(agent, 'inviteMember').mockImplementation(() => new Promise<void>((resolve, reject) => { settle = refused ? () => reject(new AgentError('offline', OFFLINE)) : resolve }))
    await draw(true)
    await invite('Robin Lee', 'robin@example.test')
    await draw(false)
    await act(async () => { settle() })
    expect(toasts()).toEqual([refused ? `Robin Lee wasn't invited. ${OFFLINE}` : "Invited Robin Lee. Inhouse didn't email them, so send them the link."])
    expect(onClose).not.toHaveBeenCalled()
  }
})
