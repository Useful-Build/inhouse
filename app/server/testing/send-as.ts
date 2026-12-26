// A request through the real request path (api.ts with the real routes, matrix rows, stores and migrations); only
// sign-in is stood in for: `sendAs` acts as the principal it's given.
import { env } from 'cloudflare:workers'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { routes } from '../routes.ts'

export const signedIn = (memberId: string, role: 'member' | 'admin'): Principal => ({ kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${Math.random()}`, expMs: 1_800_000_600_000 })

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
export async function sendAs(principal: Principal, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
  const req = new Request(`http://brand.localhost:8787${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://brand.localhost:8787' } })
  const res = await api({ authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }, req, env, ctx, 'req-test')
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
