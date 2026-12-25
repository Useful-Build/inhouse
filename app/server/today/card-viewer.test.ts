// Who a status card's next step is written for, over the real route and test D1. It can fail by naming the Admins to
// everyone (a sole Admin is told to ask themself), or by telling a Member to do what only an Admin can.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { routes } from '../routes.ts'
import { intlZone } from '../routines/slots.ts'
import { addSlot } from './test-kit.ts'

const db = env.DB

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM routine_slots'), db.prepare('DELETE FROM today_items'), db.prepare("DELETE FROM members WHERE id IN ('m_viewer_admin', 'm_viewer_member')")])
  await db.batch([['m_viewer_admin', 'admin', 'Sam Rivera'], ['m_viewer_member', 'member', 'Dana Cole']].map(m =>
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(...m)))
})

async function nextSteps(memberId: string, role: 'member' | 'admin'): Promise<string[]> {
  const principal: Principal = { kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${role}`, expMs: Date.now() + 600_000 }
  const parts: ApiParts = { authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
  const res = await api(parts, new Request('http://brand.localhost:8787/api/today'), env, ctx, 'req-test')
  return ((await res.json()) as { items: { next: string }[] }).items.map(i => i.next)
}

it('a status card tells an Admin what to do and a Member whom to ask', async () => {
  const claimed = Date.now() - 1000
  await addSlot({ state: 'ended', failure: 'not_connected', text: "Shopify isn't connected", claimed, ended: claimed, localDate: intlZone('America/New_York')(claimed).date })
  expect(await nextSteps('m_viewer_admin', 'admin')).toEqual(['Check the Shopify connection'])
  expect(await nextSteps('m_viewer_member', 'member')).toEqual(['Ask Sam to check the Shopify connection'])
})
