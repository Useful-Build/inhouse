// @vitest-environment jsdom
// An approval's tool mark: the vendor's logo whenever the catalog or the channels know the tool (connected or not), the
// neutral glyph for a tool nothing knows.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  data: {
    tools: {
      details: { shopify: { name: 'Shopify' } },
      catalog: [{ k: 'stripe', name: 'Stripe', desc: '' }],
      channels: [{ key: 'slack', name: 'Slack' }],
    },
  },
}))
vi.mock('../../state/store', () => ({ useAgentData: () => fake.data }))
const { CardLogo } = await import('./card-logo')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const draw = (accountId: string) => { act(() => { root.render(createElement(CardLogo, { accountId })) }); return host.innerHTML }
const glyph = () => host.querySelector('span[aria-hidden="true"].text-muted-foreground') !== null

describe('CardLogo', () => {
  test('a connected tool, a catalog tool and a channel each draw their logo, never the glyph', () => {
    for (const account of ['shopify:store', 'stripe:main', 'slack:team']) {
      draw(account)
      expect(glyph(), account).toBe(false)
      expect(host.querySelector('svg, img'), account).not.toBeNull()
    }
  })

  test('a tool no list knows draws the neutral tool glyph', () => {
    draw('larkdesk:main')
    expect(glyph()).toBe(true)
  })
})
