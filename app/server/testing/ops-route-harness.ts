// The whole /api path on the real route table, for the ops routes that exist only in some builds. Tests only.
import { env as baseEnv } from 'cloudflare:workers'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { accessMatrix } from '../access-matrix.ts'
import { authenticate, checkAccess, checkOrigin } from '../auth/index.ts'
import { mintPerson, mintService } from '../auth/test-issuer-mint.ts'
import { routes } from '../routes.ts'
import type { Route } from '../routes.ts'
import { BRAND, RELEASE_ID, TEAM, authEnv, fakeStores, issuer } from './auth-fixtures.ts'
import type { Issuer } from './auth-fixtures.ts'

const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext

/** The build a route runs in: `compiled` stands in for `__INHOUSE_TEST_BUILD__`, `eval` for `__INHOUSE_EVAL_BUILD__`, `flag` for the `INHOUSE_TEST_BUILD` var. */
export interface BuildMode { compiled: boolean; flag: string | undefined; eval?: boolean }

export function opsRouteHarness(route: Pick<Route, 'method' | 'pattern'> & { handler: (compiled: boolean, evalBuild: boolean) => Route['handler'] }) {
  let made: Promise<Issuer> | undefined
  const good = () => (made ??= issuer())
  return {
    /** No mode: the product build's own table and env (both defines are false in the tests' own compile). */
    setup(mode?: BuildMode) {
      const s = fakeStores({ people: { member: { role: 'member' }, admin: { role: 'admin' } } })
      const table: readonly Route[] = mode === undefined ? routes
        : routes.map(r => (r.method === route.method && r.pattern === route.pattern ? { ...r, handler: route.handler(mode.compiled, mode.eval ?? false) } : r))
      const parts: ApiParts = {
        authenticate: async (r, e, st, n, id) => authenticate(r, e, st, n, id, (await good()).keys),
        checkOrigin, checkAccess, stores: () => s.stores, routes: table, accessMatrix, changed: async () => {},
      }
      const env = { ...baseEnv, ...authEnv() } as Env & { INHOUSE_TEST_BUILD?: string }
      if (mode !== undefined) {
        if (mode.flag === undefined) delete env.INHOUSE_TEST_BUILD
        else env.INHOUSE_TEST_BUILD = mode.flag
      }
      return (path: string, init: RequestInit = {}) => api(parts, new Request(`${BRAND.origin}${path}`, init), env, ctx, 'req-1')
    },
    /** The release token's headers. */
    release: async () => ({ 'Cf-Access-Jwt-Assertion': await mintService({ key: (await good()).key.privateJwk, iss: TEAM, aud: BRAND.aud, clientId: RELEASE_ID }), Origin: BRAND.origin }),
    /** A signed-in person's headers. */
    person: async (who: 'member' | 'admin') => ({
      'Cf-Access-Jwt-Assertion': await mintPerson({ key: (await good()).key.privateJwk, iss: TEAM, aud: BRAND.aud, sub: who, email: `${who}@example.test` }),
      Origin: BRAND.origin,
    }),
    bodyOf: async (r: Response) => JSON.parse(await r.text()),
  }
}
