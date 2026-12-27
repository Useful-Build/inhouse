// The BrandAgent class answers the model gate's three calls through its RPC surface (the gate itself: gate.test.ts).
// Ways it can fail: a call on a turn the object doesn't run is admitted, or a renew or release of a call it never
// admitted answers anything but `gone` (the egress then aborts it).
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import type { BrandAgent } from './index.ts'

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
