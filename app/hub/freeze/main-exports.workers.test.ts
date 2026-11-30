// Stage 1 M7-0b (N78, N76), the freeze: the deployable main module's export names (wrangler.hub.jsonc `main`), byte for
// byte. Each is deployed: the entrypoints the product binds, the Durable Object classes (`SignIn`, `ShopifyWriteSignIn`,
// whose names their stored data and migrations hang on) and the default handler. Generated on `main` at the M7 start
// (43519752); a diff here is Lane 4 on its own (the M7 plan, section 1). No regeneration script. Workers project: the
// module imports `cloudflare:workers`. main-exports.test.ts holds the same golden to the module's text in the node project.
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import * as main from '../index/index'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}

describe('the hub main module freeze (M7-0b)', () => {
  it('its export names are byte for byte the golden', async () => {
    expect(`${Object.keys(main).sort().join('\n')}\n`).toBe(golden('main-exports.golden.txt'))
  })

  it('each class is exported under its own name (a DO binding or entrypoint never points at another class)', () => {
    const classes = Object.entries(main).filter(([k]) => k !== 'default')
    expect(classes.map(([k, v]) => [k, (v as { name: string }).name])).toEqual(classes.map(([k]) => [k, k]))
    expect(typeof main.default.fetch).toBe('function')
  })
})
