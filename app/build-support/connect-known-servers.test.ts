// The connect screen's known-server table (Stage 1 M4-U1) mirrors the hub's manifests (N39): detect carries no settings (#790), so
// the screen passes a manifest's settings to prepare itself. Ways it could break, written first: a manifest lands in the hub and the
// screen doesn't know it, so a known server is connected without its settings (its tools come back as its own code mode).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { KNOWN_SERVERS } from '../src/screens/tools/connect/known-servers.ts'

describe('the screen\'s known servers', () => {
  it('are the hub\'s manifests, endpoint and settings for each', () => {
    // Read as text: the hub's module names a global only the hub's own build defines, so the app's type check can't compile it in.
    const src = readFileSync(new URL('../hub/connectors/mcp/manifests/index.ts', import.meta.url), 'utf8')
    const list = /export const MANIFESTS: readonly McpManifest\[\] = \[([\s\S]*?)\]\n/.exec(src)?.[1]
    expect(list, "the hub's MANIFESTS list was found").toBeDefined()
    const entries = [...(list ?? '').matchAll(/\{\s*endpoint:\s*'([^']+)',\s*settings:\s*\{([^}]*)\}\s*\}/g)]
      .map(m => [m[1]!, Object.fromEntries([...m[2]!.matchAll(/(\w+):\s*'([^']*)'/g)].map(kv => [kv[1]!, kv[2]!]))])
    // Control: a manifest line this reading missed shows as a non-empty list with no entry, which can't equal the screen's table.
    const read = (list ?? '').trim() === '' ? [] : entries.length > 0 ? entries : ['a manifest this test could not read']
    expect(read).toEqual(KNOWN_SERVERS.map((k: { endpoint: string; settings: Record<string, string> }) => [k.endpoint, k.settings]))
  })
})
