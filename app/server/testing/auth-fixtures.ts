// Shared fixtures for the auth tests (server project, Workers runtime): an invented access config, a local RS256 issuer
// standing in for the Access team domain, and in-memory fakes of the stores. No network anywhere.
import { createLocalJWKSet } from 'jose'
import type { JWTVerifyGetKey } from 'jose'
import { newTestIssuerKey } from '../auth/test-issuer-mint.ts'
import type { TestIssuerKey } from '../auth/test-issuer-mint.ts'
import type { AccessConfigSchema } from '../auth/config.ts'
import type { z } from 'zod'
import type { Principal } from '../auth/principal.ts'
import type { AuthStores, SignIn, SignInRefusal } from '../auth/stores.ts'
import type { AccessRow, CanRows } from '../auth/matrix.ts'

export const TEAM = 'https://example-team.cloudflareaccess.com'
export const BRAND = { origin: 'https://brand.example.test', aud: 'a1'.repeat(32) } as const
/** A host this deployment doesn't serve: a request to it is refused before any sign-in check. */
export const OTHER_HOST = 'https://other.example.test'
export const MONITOR_ID = 'monitor-client.access'
export const SMOKE_ID = 'smoke-client.access'
export const RELEASE_ID = 'release-client.access'
export const SMOKE_MEMBER = 'm_smoke'

/** The config as INHOUSE_ACCESS carries it (before parsing). */
export const config: z.input<typeof AccessConfigSchema> = {
  teamDomain: TEAM,
  ...BRAND,
  serviceTokens: { [MONITOR_ID]: 'monitor', [SMOKE_ID]: 'smoke', [RELEASE_ID]: 'release' },
}
export const authEnv = (c: unknown = config) => ({ INHOUSE_ACCESS: typeof c === 'string' ? c : JSON.stringify(c) })

export interface Issuer { key: TestIssuerKey; keys: JWTVerifyGetKey }
export async function issuer(): Promise<Issuer> {
  const key = await newTestIssuerKey()
  return { key, keys: createLocalJWKSet(key.jwks) }
}

/** In-memory stores. `people` maps a subject to its sign-in outcome; calls are recorded. */
export function fakeStores(opts: { people?: Record<string, { role: 'member' | 'admin' } | SignInRefusal>; fail?: boolean } = {}) {
  const calls = { resolvePerson: [] as SignIn[] }
  const boom = () => { if (opts.fail) throw new Error('D1 down') }
  const stores: AuthStores = {
    members: {
      async resolvePerson(s) {
        boom()
        calls.resolvePerson.push(s)
        const found = opts.people?.[s.subject] ?? 'not_invited'
        if (typeof found === 'string') return { refused: found }
        return { ok: { kind: 'person', memberId: `m_${s.subject}`, role: found.role, subject: s.subject, requestId: s.requestId } }
      },
      async serviceMember() { boom(); return SMOKE_MEMBER },
      async profile(id) { boom(); return { name: `Name ${id}`, email: `${id}@example.test`, photoKey: null } },
    },
  }
  return { stores, calls }
}

export const req = (origin: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  new Request(`${origin}/api/me`, { ...init, headers })

/** A sign-in's `expMs` in the fixtures: an hour past the matrix tests' clock. */
export const FIXTURE_EXP_MS = Date.parse('2026-11-20T11:00:00.000Z')

export const principals = {
  member: (memberId = 'm_member'): Principal => ({ kind: 'person', memberId, role: 'member', subject: 's_m', requestId: 'r', expMs: FIXTURE_EXP_MS }),
  admin: (memberId = 'm_admin'): Principal => ({ kind: 'person', memberId, role: 'admin', subject: 's_a', requestId: 'r', expMs: FIXTURE_EXP_MS }),
  smoke: (): Principal => ({ kind: 'service', name: 'smoke', memberId: SMOKE_MEMBER, requestId: 'r' }),
  monitor: (): Principal => ({ kind: 'service', name: 'monitor', requestId: 'r' }),
  release: (): Principal => ({ kind: 'service', name: 'release', requestId: 'r' }),
}

/**
 * The design's rows with the one door's two roles (no `inhouse`, no `brand_data` or `technical` class): the
 * independent copy server/access-matrix.ts must equal (matrix.test.ts).
 */
export const DESIGN_ROWS: readonly AccessRow[] = [
  { method: 'GET', pattern: '/api/health', class: 'open', allow: [], services: ['monitor'] },
  { method: 'GET', pattern: '/api/me', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'GET', pattern: '/api/members', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/members/invites', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/members/:id/role', class: 'baseline', allow: ['admin'] },
  { method: 'DELETE', pattern: '/api/members/:id', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/settings/personal', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'PUT', pattern: '/api/settings/personal/:key', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/settings/brand', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'PUT', pattern: '/api/settings/brand/:key', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/settings/technical', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/settings/technical/:key', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/photo', class: 'personal', allow: ['member', 'admin'] },
  { method: 'DELETE', pattern: '/api/photo', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/members/:id/photo', class: 'baseline', allow: ['member', 'admin'] },
  // The brand's logo (rows 196 to 198): an Admin changes it, the whole team sees it.
  { method: 'PUT', pattern: '/api/brand/logo', class: 'baseline', allow: ['admin'] },
  { method: 'DELETE', pattern: '/api/brand/logo', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/brand/logo', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/audit', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/audit/export.csv', class: 'baseline', allow: ['member', 'admin'] },
  // Its own class: the reporter posts with no stores.
  { method: 'POST', pattern: '/api/client-error', class: 'report', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/chats', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'POST', pattern: '/api/chats', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'GET', pattern: '/api/chats/:id', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'PUT', pattern: '/api/chats/:id/title', class: 'personal', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/chats/:id/pin', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/chats/delete', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/chats/restore', class: 'personal', allow: ['member', 'admin'] },
  // Row 177: the owner marks their chat opened.
  { method: 'POST', pattern: '/api/chats/:id/opened', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/chats/:id/turns', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'POST', pattern: '/api/turns/:turnId/interrupt', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/turns/:turnId/stop', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/runs/active', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'GET', pattern: '/api/traces/:id', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/socket', class: 'personal', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'GET', pattern: '/api/pause', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/pause', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/resume', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/models', class: 'baseline', allow: ['member', 'admin'], services: ['smoke'] },
  { method: 'POST', pattern: '/api/chats/:id/attachments', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/chats/:id/files', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/files/:fileId', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/usage', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/memory', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/memory/personal/:id/forgotten', class: 'personal', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/memory/brand/:id/forgotten', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  { method: 'GET', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  // Route 50: the test build's undrain, release only like drain (its handler answers 404 outside the test build).
  { method: 'DELETE', pattern: '/api/ops/drain', class: 'open', allow: [], services: ['release'] },
  { method: 'POST', pattern: '/api/ops/warmup', class: 'open', allow: [], services: ['release'] },
  { method: 'POST', pattern: '/api/chats/:id/session/reset', class: 'personal', allow: ['member', 'admin'] },
  // Route 51: revive one quarantined due task, release only like drain.
  { method: 'POST', pattern: '/api/ops/tasks/revive', class: 'open', allow: [], services: ['release'] },
  // Route 67: the test build's alarm-now control, release only (404 outside the test build).
  { method: 'POST', pattern: '/api/ops/alarm', class: 'open', allow: [], services: ['release'] },
  // Rows 59 to 61: Activity is everyone's; the bell is personal.
  { method: 'GET', pattern: '/api/activity', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/notifications', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/notifications/read', class: 'personal', allow: ['member', 'admin'] },
  // Rows 57 and 58: Today is everyone's; setting an item aside is a person's write.
  { method: 'GET', pattern: '/api/today', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/today/:id/aside', class: 'baseline', allow: ['member', 'admin'] },
  // Row 179: starting a fix opens the caller's own task.
  { method: 'POST', pattern: '/api/today/:id/fix', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/results', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 191 to 193: the store check's rules are the team's, people only.
  { method: 'GET', pattern: '/api/today/rules', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/today/rules', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'DELETE', pattern: '/api/today/rules/:id', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 62 to 66: the Library is everyone's; the upload is people only.
  { method: 'GET', pattern: '/api/library', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/library/uploads', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/library/:id/download', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/library/delete', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/library/restore', class: 'baseline', allow: ['member', 'admin'] },
  // Row 172: an HTML or SVG file's preview, the same people as the download.
  { method: 'GET', pattern: '/api/library/:id/preview', class: 'baseline', allow: ['member', 'admin'] },
  // Row 195: dictation's speech model, every signed-in person.
  { method: 'GET', pattern: '/api/dictation/model/:file', class: 'baseline', allow: ['member', 'admin'] },
  // Row 174: a saved deck's PDF preview, the same people as its download.
  { method: 'GET', pattern: '/api/files/:fileId/preview', class: 'baseline', allow: ['member', 'admin'] },
  // Rows 52 to 56: the Routines page, everyone's.
  { method: 'GET', pattern: '/api/routines', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/routines/:id/enabled', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/routines/:id/run', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/routines/:id/delete', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/routines/:id/restore', class: 'baseline', allow: ['member', 'admin'] },
  // Row 194: a deleted routine removed for good, the same people as its delete.
  { method: 'POST', pattern: '/api/routines/:id/purge', class: 'baseline', allow: ['member', 'admin'] },
  // Routes 68 and 69: connect start and the OAuth callback, an Admin.
  { method: 'GET', pattern: '/api/connect/callback', class: 'baseline', allow: ['admin'] },
  // Routes 70 to 72: the Tools page; everyone reads, an Admin writes.
  { method: 'GET', pattern: '/api/tools', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/tools/:accountId/paused', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/tools/:accountId/disconnect', class: 'baseline', allow: ['admin'] },
  // Routes 73 to 75: the notice channel list; everyone reads, an Admin picks and saves.
  { method: 'GET', pattern: '/api/notify/channels', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/notify/channels/available', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/notify/channels', class: 'baseline', allow: ['admin'] },
  // Routes 182 to 187: Inhouse in Slack; everyone reads and links their own account, an Admin sets it.
  { method: 'GET', pattern: '/api/slack', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/slack', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/slack/channels', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/slack/link', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/slack/link/callback', class: 'personal', allow: ['member', 'admin'] },
  { method: 'DELETE', pattern: '/api/slack/link', class: 'personal', allow: ['member', 'admin'] },
  // The test build's test-fakes hook, release only like route 67.
  { method: 'POST', pattern: '/api/ops/test-fakes', class: 'open', allow: [], services: ['release'] },
  // Rows 77 to 79. Team memory approval: admins only. Skills: everyone reads (names only, no instructions).
  { method: 'GET', pattern: '/api/memory/waiting', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/memory/brand/:id/approved', class: 'baseline', allow: ['admin'] },
  // Row 188: how one proposal stands, its state to everyone.
  { method: 'GET', pattern: '/api/memory/brand/:id/proposals/:rev', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/skills', class: 'baseline', allow: ['member', 'admin'] },
  // Brand skills (rows 84 and 85): everyone reads a skill's full text; people delete one, the store decides whose.
  { method: 'GET', pattern: '/api/skills/:name', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/skills/brand/:id/delete', class: 'baseline', allow: ['member', 'admin'] },
  // Row 87: people share a brand skill or take it back; the store decides whose.
  { method: 'POST', pattern: '/api/skills/brand/:id/sharing', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/routines/:id/runs', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/routines/:id/runs/:chatId', class: 'baseline', allow: ['member', 'admin'] },
  // Shopify's privacy webhooks (outside sign-in, HMAC-authenticated) and the runbook's close, release only.
  { method: 'POST', pattern: '/api/webhooks/shopify/customers-data-request', class: 'webhook', allow: [] },
  { method: 'POST', pattern: '/api/webhooks/shopify/customers-redact', class: 'webhook', allow: [] },
  { method: 'POST', pattern: '/api/webhooks/shopify/shop-redact', class: 'webhook', allow: [] },
  { method: 'POST', pattern: '/api/webhooks/slack/events', class: 'webhook', allow: [] },
  { method: 'POST', pattern: '/api/webhooks/slack/actions', class: 'webhook', allow: [] },
  { method: 'POST', pattern: '/api/ops/privacy-requests/:id/close', class: 'open', allow: [], services: ['release'] },
  // Export everything (row 95): Admins only.
  { method: 'GET', pattern: '/api/data-access/export', class: 'baseline', allow: ['admin'] },
  // Export everything's check (row 96): row 95's access.
  { method: 'GET', pattern: '/api/data-access/export/check', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/permissions', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/permissions/:id/remove', class: 'baseline', allow: ['member', 'admin'] },
  // A chat's long job and its Cancel (rows 100 and 101), the owner's only.
  { method: 'GET', pattern: '/api/chats/:id/job', class: 'personal', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/jobs/:id/cancel', class: 'personal', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/actions', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/actions/:id', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/actions/:id/answer', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/actions/:id/resolve', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/actions/:id/items', class: 'baseline', allow: ['member', 'admin'] },
  // The asker's withdraw.
  { method: 'POST', pattern: '/api/actions/:id/withdraw', class: 'baseline', allow: ['member', 'admin'] },
  // Stopping the rest of a bulk change.
  { method: 'POST', pattern: '/api/actions/:id/stop', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'GET', pattern: '/api/questions', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'POST', pattern: '/api/questions/:id/answer', class: 'baseline', allow: ['member', 'admin'] },
  // The ceiling (rows 150 and 151).
  { method: 'GET', pattern: '/api/ceiling', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/ceiling/:operation', class: 'baseline', allow: ['admin'] },
  // The Shopify tool list (row 152): read only, so a Member reads it too.
  { method: 'GET', pattern: '/api/tools/shopify/tools', class: 'baseline', allow: ['member', 'admin'] },
  // A tool connected by address (rows 160 to 169 and 171): an Admin; a Member reads its tools (row 168).
  { method: 'POST', pattern: '/api/tools/connections/detect', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/tools/connections', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/tools/connections/:id/trusted', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/tools/connections/:id/signin/start', class: 'baseline', allow: ['admin'] },
  { method: 'PUT', pattern: '/api/tools/connections/:id/credential', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/tools/connections/:id/check', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/tools/connections/:id/tools', class: 'baseline', allow: ['member', 'admin'] },
  { method: 'PUT', pattern: '/api/tools/connections/:id/tools', class: 'baseline', allow: ['admin'] },
  { method: 'DELETE', pattern: '/api/tools/connections/:id', class: 'baseline', allow: ['admin'] },
  { method: 'POST', pattern: '/api/tools/connections/:id/about/draft', class: 'baseline', allow: ['admin'] },
  { method: 'GET', pattern: '/api/tools/connections/:id/icon/:hash', class: 'baseline', allow: ['member', 'admin'] },
  // Row 170: the public Client ID Metadata Document, outside sign-in.
  { method: 'GET', pattern: '/oauth/client.json', class: 'webhook', allow: [] },
]

/** `CanRows` as the design's access table maps them. */
export const DESIGN_CAN_ROWS: CanRows = {
  invite: { method: 'POST', pattern: '/api/members/invites' },
  changeRole: { method: 'PUT', pattern: '/api/members/:id/role' },
  remove: { method: 'DELETE', pattern: '/api/members/:id' },
  editBrandSettings: { method: 'PUT', pattern: '/api/settings/brand/:key' },
  editTechnical: { method: 'PUT', pattern: '/api/settings/technical/:key' },
  approveMemory: { method: 'PUT', pattern: '/api/memory/brand/:id/approved' },
  exportData: { method: 'GET', pattern: '/api/data-access/export' },
}

const unwired = () => Promise.reject(new Error('stores not wired'))

/**
 * Stores whose every call throws (test-only, so it never reaches the product bundle): every sign-in that needs D1
 * answers 503 and nothing is let through. Only `monitor` (no member row) gets a principal.
 */
export const unwiredStores: AuthStores = {
  members: { resolvePerson: unwired, serviceMember: unwired, profile: unwired },
}
