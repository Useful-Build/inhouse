// @vitest-environment jsdom
// A tool connected by address in the Tools list. Ways it could break: the reader's own personal connection isn't marked
// as theirs ("Only you"), or everyone's is.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolDetail } from '../../../agent/types'
import { McpRow } from './McpRow'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const detail = (personal: boolean): ToolDetail => ({
  accountId: 'mcp:desk', name: 'Help desk', desc: 'Tickets', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: false,
  connection: { id: 'mcp:desk', state: 'live', path: 'none', trusted: false, changed: 0, ...(personal ? { personal: true as const } : {}) },
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

test('the reader\'s own personal connection says Only you; everyone\'s says nothing of the kind', async () => {
  for (const personal of [true, false]) {
    const d = detail(personal)
    await act(async () => root.render(createElement(McpRow, { detail: d, connection: d.connection!, who: 'admin', onOpen: () => {} })))
    expect(host.querySelector('[data-only-you]')?.textContent ?? null, String(personal)).toBe(personal ? 'Only you' : null)
  }
})
