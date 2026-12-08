// The connect screen's known-server table mirrors the hub's manifests: detect carries no settings, so
// the screen passes a manifest's settings to prepare itself. Ways it could break, written first: a manifest lands in the hub and the
// screen doesn't know it, so a known server is connected without its settings (its tools come back as its own code mode).
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { KNOWN_SERVERS } from '../src/screens/tools/connect/known-servers.ts'

describe('the screen\'s known servers', () => {
  it('are the hub\'s manifests, endpoint and settings for each', () => {
    // Read as text: the hub's module names a global only the hub's own build defines, so the app's type check can't compile it in.
    // Each entry of the list is a manifest constant of its own file in that directory (`export const NAME: McpManifest = {`).
    const dir = new URL('../hub/connectors/mcp/manifests/', import.meta.url)
    const src = readFileSync(new URL('index.ts', dir), 'utf8')
    const list = /export const MANIFESTS: readonly McpManifest\[\] = \[([\s\S]*?)\]\n/.exec(src)?.[1]
    expect(list, "the hub's MANIFESTS list was found").toBeDefined()
    const names = (list ?? '').split(',').map(n => n.trim()).filter(n => n.length > 0)
    const files = readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).map(f => readFileSync(new URL(f, dir), 'utf8'))
    const entries = names.map(name => {
      const body = files.map(f => new RegExp(`export const ${name}: McpManifest = \\{\\s*endpoint:\\s*'([^']+)',\\s*settings:\\s*\\{([^}]*)\\}`).exec(f)).find(m => m !== null)
      return body ? [body[1]!, Object.fromEntries([...body[2]!.matchAll(/(\w+):\s*'([^']*)'/g)].map(kv => [kv[1]!, kv[2]!]))] : `a manifest this test could not read: ${name}`
    })
    // Control: a manifest this reading missed shows as a line naming it, which can't equal the screen's table.
    expect(entries).toEqual(KNOWN_SERVERS.map((k: { endpoint: string; settings: Record<string, string> }) => [k.endpoint, k.settings]))
  })
})
