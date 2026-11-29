// The demo's connect-by-address calls (Stage 1 M4-U1; D3: the demo shows only what a brand's people see, M4-U2b adds any behavior).
// Ways it could break, written first: a call in the demo resolves (so a page that finds its way there shows a fake connection), or it
// refuses with a notice the person didn't ask for, or the refusal isn't an AgentError the screen can say in its own words.
import { describe, expect, it, vi } from 'vitest'
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { MockAgent } = await import('./mock')
const { AgentError } = await import('./types')

describe('the demo refuses every connect-by-address call', () => {
  it('each rejects with an unavailable AgentError, and no notice is sent', async () => {
    const a = new MockAgent()
    const sent: unknown[] = []
    a.onNotice(n => sent.push(n))
    const calls: [string, () => Promise<unknown>][] = [
      ['detect', () => a.connections.detect('https://mcp.example.com/mcp')],
      ['prepare', () => a.connections.prepare({ slug: 'example', name: 'Example', about: '', adminMaySignIn: false, binding: { transport: 'connector', connector: 'example', settings: {} } })],
      ['read', () => a.connections.read('mcp:example')],
      ['startSignIn', () => a.connections.startSignIn('mcp:example')],
      ['giveCredential', () => a.connections.giveCredential('mcp:example', { kind: 'key', key: 'k' })],
      ['tools', () => a.connections.tools('mcp:example')],
      ['confirmTools', () => a.connections.confirmTools('mcp:example', { generation: 1, ifRev: 1, tools: [{ name: 'a', defHash: '0'.repeat(64), mode: 'read' }] })],
    ]
    for (const [name, call] of calls) {
      const e = await call().then(() => null, (x: unknown) => x)
      expect(e, name).toBeInstanceOf(AgentError)
      expect((e as InstanceType<typeof AgentError>).code, name).toBe('unavailable')
      expect((e as Error).message, name).toBe("Connecting a tool by address isn't available in this demo.")
    }
    expect(sent).toEqual([])
  })
  it('the demo\'s tools are unchanged: no tool carries a connection', () => {
    const t = new MockAgent().read().tools
    expect(Object.values(t.details).some(d => d.connection !== undefined)).toBe(false)
    expect(t.connectionsUnreadable).toBeUndefined()
  })
})
