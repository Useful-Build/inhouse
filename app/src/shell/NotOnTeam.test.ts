// @vitest-environment jsdom
// The not-on-team screen's Sign out. Way it could fail, written first: it goes to Access's logout and leaves the saved
// session (the drafts and view choices of whoever was signed in) in this browser.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

const order = vi.hoisted(() => [] as string[])
vi.mock('../agent', () => ({ agent: { me: () => null, signOutUrl: () => '/cdn-cgi/access/logout' }, demo: null }))
vi.mock('../state/store-session', () => ({ endSession: () => { order.push('endSession') } }))
// The app's Button brings the store with it; a plain button is all this screen's press needs.
vi.mock('../ui', () => ({ Button: (p: object) => createElement('button', p) }))
const { NotOnTeam } = await import('./NotOnTeam')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

test('Sign out ends the saved session before it goes to the logout', async () => {
  vi.stubGlobal('location', { assign: (url: string) => { order.push(`assign ${url}`) } })
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(NotOnTeam)))
  const out = [...host.querySelectorAll('button')].find(b => b.textContent === 'Sign out')!
  await act(async () => { out.click() })
  expect(order).toEqual(['endSession', 'assign /cdn-cgi/access/logout'])
  act(() => root.unmount()); host.remove(); vi.unstubAllGlobals()
})
