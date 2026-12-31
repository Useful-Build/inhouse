// @vitest-environment jsdom
// A tool connected by address in the Tools list. Ways it could break: the reader's own personal connection isn't marked
// as theirs ("Only you"), or everyone's is.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolDetail } from '../../../agent/types'
import type { LogoKey } from '../../../../shared/known-logo'
import type { UpdateLine } from '../update-words'
import { TooltipProvider } from '@/components/ui/tooltip'
import { McpRow } from './McpRow'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const detail = (personal: boolean, logo?: LogoKey): ToolDetail => ({
  accountId: 'mcp:desk', name: 'Help desk', desc: 'Tickets', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: false,
  connection: { id: 'mcp:desk', state: 'live', path: 'none', trusted: false, changed: 0, ...(personal ? { personal: true as const } : {}), ...(logo === undefined ? {} : { logo }) },
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

test('the reader\'s own personal connection says Only you; everyone\'s says nothing of the kind', async () => {
  for (const personal of [true, false]) {
    const d = detail(personal)
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpRow, { detail: d, connection: d.connection!, who: 'admin', onOpen: () => {} }))))
    expect(host.querySelector('[data-only-you]')?.textContent ?? null, String(personal)).toBe(personal ? 'Only you' : null)
  }
})

test("the name's button is described by who uses it, what it's for and how it stands; a pause comes before anything else wrong", async () => {
  const described = async (d: ToolDetail, found: UpdateLine | null = null) => {
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpRow, { detail: d, connection: d.connection!, who: 'admin', onOpen: () => {}, found }))))
    const ids = host.querySelector('[data-card-open]')!.getAttribute('aria-describedby')!.split(' ')
    return ids.map(id => {
      const e = document.getElementById(id)!.cloneNode(true) as HTMLElement
      const said = e.querySelector('[aria-label]')?.getAttribute('aria-label')
      // An icon's name is hidden from a screen reader.
      e.querySelectorAll('[aria-hidden="true"]').forEach(i => i.remove())
      return said ?? e.textContent
    })
  }
  expect(await described(detail(true))).toEqual(['Only you', 'Tickets', 'Connected'])
  expect(await described(detail(false), { text: '', warn: false, action: 'View', short: '2 new' })).toEqual(['Tickets', '2 new'])
  const lost = detail(false)
  lost.connection!.state = 'sign_in_again'
  expect(await described({ ...lost, paused: true })).toEqual(['Tickets', 'Paused'])
})

test('a known vendor address shows its logo, not the initials; an unknown one keeps the initials', async () => {
  const slack = { ...detail(false, 'slack'), name: 'Slack workspace' }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpRow, { detail: slack, connection: slack.connection!, who: 'admin', onOpen: () => {} }))))
  expect(host.querySelector('img')?.getAttribute('src')).toBe('/logos/slack.svg')
  expect(host.querySelector('[data-mcp-row] > [data-card-face] > span')?.textContent).toBe('')
  const lark = { ...detail(false), name: 'Larkdesk' }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpRow, { detail: lark, connection: lark.connection!, who: 'admin', onOpen: () => {} }))))
  expect(host.querySelector('img')).toBeNull()
  expect(host.querySelector('[data-mcp-row] > [data-card-face] > span')?.textContent).toBe('LA')
})
