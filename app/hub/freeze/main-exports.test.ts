// Stage 1 M7-0b (N78, N76), the freeze: the deployable main module's export names, read from its text in the node project
// (main-exports.workers.test.ts holds the module's own exports to the same golden in workerd). Each name is deployed, and
// M7-H1 re-exports `ShopifyWriteSignIn` by name from a registry (N79): never `export *`, which the workers pool can't read.
/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'

const GOLDENS = import.meta.glob<string>('./goldens/*', { query: '?raw', import: 'default', eager: true })
const golden = (name: string): string => {
  const text = GOLDENS[`./goldens/${name}`]
  if (text === undefined) throw new Error(`no golden ./goldens/${name}`)
  return text
}
const MAIN = Object.values(import.meta.glob<string>('../index/index.ts', { query: '?raw', import: 'default', eager: true }))[0]

describe('the hub main module freeze (M7-0b), from its text', () => {
  it('its export names are byte for byte the golden, each exported by name', async () => {
    if (MAIN === undefined) throw new Error('no hub/index/index.ts')
    const text = MAIN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    expect(text).not.toMatch(/^export \*/m)
    const names = [
      ...[...text.matchAll(/^export (?:abstract )?class (\w+)/gm)].map(m => m[1]!),
      ...[...text.matchAll(/^export (?:const|let|var|function|async function) (\w+)/gm)].map(m => m[1]!),
      // A type-only specifier (`type Foo` or `type Foo as Bar`) is no runtime export: dropped before its alias is read.
      ...[...text.matchAll(/^export \{([^}]+)\}/gm)].flatMap(m => m[1]!.split(',').map(n => n.trim()).filter(n => n !== '' && !n.startsWith('type ')).map(n => n.split(/\s+as\s+/).at(-1)!)),
      ...(/^export default /m.test(text) ? ['default'] : []),
    ].sort()
    expect(`${names.join('\n')}\n`).toBe(golden('main-exports.golden.txt'))
  })
})
