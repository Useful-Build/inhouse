// The BrandAgent class answers the model gate's three calls through its RPC surface (the gate itself: gate.test.ts).
// Ways it can fail: a call on a turn the object doesn't run is admitted, or a renew or release of a call it never
// admitted answers anything but `gone` (the egress then aborts it).
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import type { BrandAgent } from './index.ts'

describe('the gate through the class (PR 2b)', () => {
  it('a turn the object does not run: admit answers busy (503 for that call); renew and release answer gone', async () => {
    const agent = env.BRAND_AGENT.getByName(`gate-rpc-${Math.random()}`)
    const worst = { model: 'claude-sonnet-5-5', inputTokens: 10, maxTokens: 10, modifiers: {}, micro: 1 }
    const usage = { inputTokens: 1, outputTokens: 1, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 1 }
    expect(await agent.admitModelCall('t_AAAAAAAAAAAAAAAAAAAAAA', 'call-1', worst)).toEqual({ busy: true })
    expect(await agent.renewModelCall('t_AAAAAAAAAAAAAAAAAAAAAA', 'call-1', usage)).toEqual({ gone: true })
    expect(await agent.releaseModelCall('t_AAAAAAAAAAAAAAAAAAAAAA', 'call-1', { usage, cut: false })).toEqual({ gone: true })
  })
})

describe('a socket error', () => {
  it('logs exactly one socket_error line under the upgrade\'s request id: the safe name, never the message', async () => {
    const agent = env.BRAND_AGENT.getByName(`socket-error-${Math.random()}`)
    const ws = { deserializeAttachment: () => ({ p: { kind: 'person', memberId: 'm_x' }, leaseEndsMs: 0, runs: {}, requestId: 'req-sock' }) } as unknown as WebSocket
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await runInDurableObject(agent, (i: BrandAgent) => i.webSocketError(ws, new TypeError('socket text CANARY-ws')))
      const lines = spy.mock.calls.map(a => a[0] as Record<string, unknown>).filter(l => l.event === 'socket_error')
      expect(lines).toEqual([{ event: 'socket_error', requestId: 'req-sock', error: 'TypeError' }])
      expect(JSON.stringify(spy.mock.calls)).not.toContain('CANARY-ws')
    } finally {
      spy.mockRestore()
    }
  })
})
