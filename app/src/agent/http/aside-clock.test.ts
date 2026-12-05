// A card set aside is stamped with one moment. The stamp is `{ iso, ms }` and the contract refuses a pair that names two
// moments (InstantSchema), so building it from two clock reads, which differ whenever the clock ticks between them, made
// a pair the client's own checks could refuse. This clock ticks on every read: the pair must still agree.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from './client'
import { chatRow, iso, reads, server } from './testing/fake-server'
import type { Routes } from './testing/fake-server'

const ID = `p_${'a'.padEnd(22, 'x')}`
const card = {
  id: ID, sev: 'red', area: 'Orders', title: 'a', sub: 's', logos: ['shopify'], cost: { minor: 0, currency: 'USD' }, costNote: '', next: 'n', doneText: 'Nothing done yet',
  found: [], sources: [], draft: { title: 'n', lines: [], cta: 'Approve' }, draftedAt: iso(1000),
}

describe('a card set aside', () => {
  test('is stamped with one moment even when the clock ticks between reads', async () => {
    const routes: Routes = {
      ...reads({ chats: [chatRow('c1')] }),
      'GET /api/today': () => ({ body: { items: [card], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } }),
      [`PUT /api/today/${ID}/aside`]: () => ({ status: 500, body: { error: 'x' } }),
    }
    const s = server(routes)
    let t = 10_000
    const agent = new HttpAgent({ fetch: s.fetch, now: () => t++ })
    await agent.whenLoaded()
    const seen: Array<{ iso: string; ms: number }> = []
    const off = agent.subscribe(() => {
      const r = agent.getSnapshot().setAside[ID]
      if (r) seen.push(r.at, r.loggedAt)
    })
    await agent.setAside(ID, 'dismissed').catch(() => undefined)
    off()
    expect(seen.length).toBeGreaterThan(0)
    for (const at of seen) expect(Date.parse(at.iso)).toBe(at.ms)
  })
})
