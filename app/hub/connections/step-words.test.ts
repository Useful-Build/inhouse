// A task's step names the work and the tool. Ways it can fail: a tool added to a registry or a reviewed server falls to
// "Using one of your tools" or to words that name nothing; a pack's read points at another connector; a vendor we
// reviewed isn't one the chat treats as reviewed (or the other way round).
import { describe, expect, it } from 'vitest'
import { LOOKED_UP, REVIEWED_VENDORS, connectedRead } from '../../shared/connected-step'
import { knownLogoForEndpoint } from '../../shared/known-logo'
import { PACKS } from '../../shared/packs/installed'
import { GENERIC_LABEL, stepOf } from '../../shared/step-label'
import { connectors } from '../connectors'
import { MANIFESTS } from '../connectors/mcp/manifests'
import { WRITE_OPERATIONS } from '../index/contract'
import { hubNamesFor } from './snapshot'

describe('every tool in the hub\'s registry has its own words', () => {
  // A server-only tool is never a session's, so it is never a step.
  const tools = connectors.flatMap(c => c.tools.filter(t => !('audience' in t && t.audience === 'server')).map(t => ({ name: t.name, connector: c.id })))

  it('a read, under the name the model calls it by', () => {
    expect(tools.length).toBeGreaterThan(0)
    for (const t of tools) expect(stepOf(`mcp__apps__${t.name}`).label, t.name).not.toBe(GENERIC_LABEL)
  })

  it("a pack's reads say their work and tool, and are the registry's own", () => {
    for (const p of PACKS) {
      for (const r of p.reads) {
        expect(tools.find(t => t.name === r.key)?.connector, r.key).toBe(r.connector)
        expect(stepOf(`mcp__apps__${r.key}`), r.key).toEqual({ label: `${r.step} in Shopify`, app: 'shopify' })
      }
    }
  })

  it('a change of ours', () => {
    for (const k of WRITE_OPERATIONS.filter(k => k !== 'mcp.tool.call')) {
      expect(stepOf(`mcp__actions__${k.replaceAll('.', '_')}`).label, k).toMatch(/^Getting a change ready in \w+$/)
    }
  })
})

describe('every read a manifest classes says what it reads', () => {
  const slug = 'x1'
  it.each(MANIFESTS.map(m => [new URL(m.endpoint).hostname, m] as const))('%s', (_host, m) => {
    const vendor = knownLogoForEndpoint(m.endpoint)
    const reads = Object.entries(m.tools).filter(([, c]) => c === 'read').map(([name]) => ({ name, nameHash: 'a'.repeat(64) }))
    if (reads.length === 0) return
    expect(vendor).not.toBeNull()
    for (const [name, hub] of hubNamesFor(slug, reads, [])) {
      const words = connectedRead(vendor!, hub.slice(slug.length + 1))
      expect(words, name).not.toBe(LOOKED_UP)
      expect(words, name).toMatch(/^(Reading|Searching|Checking|Looking up) [a-z][a-z' -]+$/)
    }
  })

  it('the vendors the chat treats as reviewed are the manifests\' (Higgsfield\'s review classes no tool)', () => {
    const vendors = MANIFESTS.flatMap(m => knownLogoForEndpoint(m.endpoint) ?? [])
    expect([...REVIEWED_VENDORS].sort()).toEqual(vendors.sort())
  })
})
