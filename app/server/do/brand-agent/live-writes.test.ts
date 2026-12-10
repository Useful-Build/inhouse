// Count guard: a streamed text delta reaches the browser's socket without a storage write. The live lane (`liveFrames`,
// core-ingest.ts) is driven with 100 batches of 5 deltas each; the object's SQLite statements and the D1 projection are
// counted, and no write may come from a delta. No clock.
// Ways it can go wrong, written first:
//  - a delta is stored (an events row, a part, a turn's progress) before it is sent, so every streamed word costs a write;
//  - a delta writes to D1 (the chat's projection) on its way to the socket;
//  - the lane writes something per batch that a long answer multiplies (a counter, a last-seen row).
// The order of live frames against stored events is pinned in live-order.test.ts, the lane's rules in sockets.test.ts.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import type { SocketPrincipal } from './sockets.ts'
import { MEMBER, T0, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { countingD1 } from '../../testing/counting-d1.ts'
import { hashRunToken } from './tokens.ts'

const FILE = 'server/do/brand-agent/live-writes.test.ts'
const PATH = 'per streamed text delta (to the browser\'s socket)'
const BATCHES = 100
const DELTAS_PER_BATCH = 5
const WRITE = /^\s*(insert|update|delete|replace|create|drop|alter)\b/i
const owner: SocketPrincipal = { kind: 'person', memberId: MEMBER, role: 'member', expMs: T0 + 2 * 60 * 60_000 }

describe('streamed text deltas', () => {
  it('reach the socket with no SQL write in the object and no D1 write, however long the answer', async () => {
    const d1 = countingD1(env.DB)
    await inAgent(async h => {
      const minted: string[] = []
      const mint = h.tokens.mint.bind(h.tokens)
      h.tokens.mint = async (g, now) => { const t = await mint(g, now); minted.push(t); return t }
      const a = await h.submit('c1', 'key-live-writes')
      if (!('turnId' in a)) throw new Error(`not admitted: ${JSON.stringify(a)}`)
      await settle()
      h.push(a.turnId, ev.started())
      const ws = h.connect(owner, '2').ws!
      await h.say(ws, { type: 'attach', runId: a.runId, fromSeq: 0 })
      ws.take()
      const hash = await hashRunToken(minted[0]!)

      const writes: string[] = []
      const real = h.sql.exec.bind(h.sql)
      const spy = vi.spyOn(h.sql, 'exec').mockImplementation(((query: string, ...bindings: unknown[]) => {
        if (WRITE.test(query)) writes.push(query.trim().slice(0, 60))
        return real(query, ...bindings)
      }) as typeof h.sql.exec)
      const d1Before = d1.n.writes
      let offset = 0
      for (let i = 0; i < BATCHES; i++) {
        const frames = Array.from({ length: DELTAS_PER_BATCH }, () => ({ kind: 'text' as const, block: 0, offset: offset++, text: 'w', after: 0 }))
        expect(h.core.liveFrames(hash, { turnId: a.turnId, frames })).toEqual({ followed: true })
      }
      spy.mockRestore()

      // The test must not pass for lack of traffic: every batch reached the socket.
      const sent = ws.out.flatMap(m => (m.type === 'live' ? m.frames : []))
      expect(sent, countGuard(PATH, 'deltas that reached the socket (the guard is only worth anything if they do)', FILE)).toHaveLength(BATCHES * DELTAS_PER_BATCH)
      expect(writes, countGuard(PATH, 'SQL writes in the BrandAgent', FILE)).toEqual([])
      expect(d1.n.writes - d1Before, countGuard(PATH, 'D1 writes', FILE)).toBe(0)
    }, { db: d1.db })
  })
})
