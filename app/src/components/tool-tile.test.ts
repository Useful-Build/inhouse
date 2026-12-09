// @vitest-environment jsdom
// A tool's tile in the composer's tools menu and logo stack. Ways it could break: a tool connected by a known vendor address
// draws its initials instead of the logo the Tools page shows, or the stack's overlap hides a letter of an unknown one.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolDetail } from '../agent/types'
import type { LogoKey } from '../../shared/known-logo'
import { ToolTile } from './ToolTile'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const connected = (name: string, logo?: LogoKey): ToolDetail => ({
  accountId: 'mcp:x', name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: false,
  connection: { id: 'mcp:x', state: 'live', path: 'none', trusted: false, changed: 0, ...(logo === undefined ? {} : { logo }) },
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const draw = (detail: ToolDetail, round: boolean) => act(async () => root.render(createElement(ToolTile, { k: 'mcp:x', detail, round })))

test('a connection with a known vendor address shows that logo in the menu and the stack, not its initials', async () => {
  for (const round of [false, true]) {
    await draw(connected('Slack workspace', 'slack'), round)
    expect(host.querySelector('img')?.getAttribute('src'), String(round)).toBe('/logos/slack.svg')
    expect(host.textContent, String(round)).toBe('')
  }
})

test('an unknown address keeps two letters in the menu and one in the stack, where the next tile covers its right edge', async () => {
  await draw(connected('Mailchimp'), false)
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).toBe('MA')
  await draw(connected('Mailchimp'), true)
  expect(host.querySelector('img')).toBeNull()
  expect(host.textContent).toBe('M')
})
