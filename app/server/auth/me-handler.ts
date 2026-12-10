// `GET /api/me` (route 2, p2-design section 11): who is signed in and what they may do. `can` comes from the same
// access-matrix rows `checkAccess` reads, so the UI never offers what the server refuses.
import type { Me } from '../../shared/contract/me.ts'
import { photoUrl } from '../db/photos.ts'
import { warmOnOpen, type WarmContext } from '../do/runner/keep-warm.ts'
import { apiError, apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'
import { canFor } from './matrix.ts'
import type { AccessRow, CanRows } from './matrix.ts'
import type { MemberPrincipal } from './principal.ts'
import type { AuthStores } from './stores.ts'

/** `Me` for a principal with a member row and its profile. */
export function buildMe(principal: MemberPrincipal, profile: { name: string; email: string | null; photoKey: string | null }, rows: readonly AccessRow[], canRows: CanRows, nowMs: number): Me {
  const role = principal.kind === 'person' ? principal.role : 'member'
  return {
    memberId: principal.memberId,
    name: profile.name,
    email: profile.email,
    role,
    can: canFor(principal, rows, canRows, nowMs),
    photoUrl: profile.photoKey ? photoUrl(principal.memberId, profile.photoKey) : null,
  }
}

declare const __INHOUSE_EVAL_BUILD__: boolean

/**
 * The route's handler, given the committed rows and their `CanRows` (server/routes.ts wires it). It reads the stores
 * and the clock from its context: `nowMs` is the request's one clock, so `can` matches what api.ts decided.
 * `evalBrand: true` only in the eval build (`compiledEval`, the compile-time flag; a seam for the unit tests) on a
 * deployment whose config sets `INHOUSE_EVAL_BRAND = "1"` (p3-eval-observability rev 2, "The eval-brand marker").
 */
export function meHandler(deps: { rows: readonly AccessRow[]; canRows: CanRows; compiledEval?: boolean; warm?: (c: WarmContext) => void }): Handler {
  const compiledEval = deps.compiledEval ?? __INHOUSE_EVAL_BUILD__
  const warm = deps.warm ?? warmOnOpen
  return async ({ principal, requestId, nowMs, stores, env, ctx }) => {
    // monitor and release have no member row (and no row 2 entry: checkAccess refuses them first).
    if (principal.kind === 'service' && principal.name !== 'smoke') return apiError('forbidden')
    if (!stores) throw new Error('GET /api/me has no stores: its row must not be a report row')
    let profile: Awaited<ReturnType<AuthStores['members']['profile']>>
    try {
      profile = await stores.members.profile(principal.memberId)
    } catch (err) {
      console.error({ event: 'me_profile_failed', requestId, error: err instanceof Error ? err.name : 'unknown' })
      return apiError('unavailable')
    }
    if (!profile) {
      console.error({ event: 'me_without_member_row', requestId })
      return apiError('unknown')
    }
    // A person opened the app: the first runner is started (or kept) now, so their first send finds it up.
    if (principal.kind === 'person') warm({ env, ctx })
    const evalBrand = compiledEval && (env as { INHOUSE_EVAL_BRAND?: unknown }).INHOUSE_EVAL_BRAND === '1'
    return apiJson({ ...buildMe(principal, profile, deps.rows, deps.canRows, nowMs), ...(evalBrand ? { evalBrand: true as const } : {}) })
  }
}
