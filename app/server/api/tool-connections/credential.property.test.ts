// Route 166's property (Stage 1 M4-B, N42): whatever key is given and however the hub answers, the key goes to the hub
// once, in the one field that holds it, and comes back from nowhere: not the answer (any status), not a header, not an audit
// line, not a copy row, not a console line. A hub refusal's own text, which may hold anything, is never echoed. The key is a
// fixture-only canary with a random tail over the whole allowed alphabet, so the check is a plain search for it.
// Plants (the PR body): the refusal's message echoed; the key written to the audit line's args; the key in a reason.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, beforeEach, expect, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import type { HubError, HubResult } from '../../../hub/index/contract.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, reqId } from '../../db/test-support.ts'
import { credentialHandlers } from './credential.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
const ID = 'mcp:propdesk'

let inhouse: Principal
beforeAll(async () => {
  const s = `ih-cp-${Math.random().toString(36).slice(2, 8)}`
  const ih = await stores.members.resolveInhouse({ subject: s, email: `${s}@example.test`, requestId: reqId(), nowMs: T })
  inhouse = { kind: 'inhouse', memberId: ih.memberId, subject: ih.subject, grant: null, requestId: reqId(), expMs: 4_102_444_800_000 }
})

let consoleLines: string[] = []
beforeEach(() => {
  consoleLines = []
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleLines.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

const ALPHABET = Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i))
const tail = fc.array(fc.constantFrom(...ALPHABET), { minLength: 4, maxLength: 150 }).map(c => c.join(''))
const keyArb = tail.map(t => `CANARY-${t}`)
const codes = ['connect_refused', 'connect_stale', 'paused', 'not_configured', 'invalid_args', 'upstream_unavailable', 'key_unavailable', 'internal', 'not_built', 'rate_limited', 'definition_changed', 'needs_key', 'credentials_rejected', 'unknown_tool'] as const
const answerArb = fc.oneof(
  fc.constant<'ok'>('ok'),
  fc.record({ code: fc.constantFrom(...codes), reason: fc.constantFrom('credential_rejected', 'open_without_credential', 'unreachable', 'not a reason'), echo: fc.boolean() }),
)

test.prop({ key: keyArb, answer: answerArb, kind: fc.constantFrom('key', 'client') as fc.Arbitrary<'key' | 'client'> }, { numRuns: 40 })('the key is in nothing the route answers or writes', async ({ key, answer, kind }) => {
  const seen: unknown[] = []
  const hubAnswer = (): HubResult<{ state: string }> => {
    if (answer === 'ok') return { ok: true, value: { state: 'needs_review' } }
    // The hub's own text is the worst case: it may hold the key (a bug, or a server echoing it) and a listed reason.
    const message = `${answer.code === 'connect_refused' ? 'connect refused by the provider: ' : ''}${answer.reason} ${answer.echo ? key : ''}`
    return { ok: false, error: { code: answer.code, message } as HubError }
  }
  const hub = { setConnectionCredential: async (_scope: unknown, req: unknown) => { seen.push(req); return hubAnswer() } }
  const since = await lastLineId(db)
  const body = kind === 'key' ? { kind: 'key', key } : { kind: 'client', clientId: 'client-1', clientSecret: key }
  const { c } = ctx(stores, inhouse, { method: 'PUT', path: `/api/tools/connections/${ID}/credential`, params: { id: ID }, body, nowMs: T })
  const r = await credentialHandlers({ testBuild: true }).setConnectionCredential({ ...c, env: { HUB_CONNECT: hub, INHOUSE_TEST_BUILD: '1' } } as never)

  // Control: the hub was asked exactly once and was given the key, in the credential's own field and nowhere else.
  expect(seen).toHaveLength(1)
  const given = (seen[0] as { credential: Record<string, unknown> }).credential
  expect(kind === 'key' ? given.key : given.clientSecret).toBe(key)
  expect(JSON.stringify({ ...(seen[0] as object), credential: undefined }).includes(key)).toBe(false)

  // Nothing returns it.
  const lines = JSON.stringify(await linesSince(db, since))
  const rows = JSON.stringify((await db.prepare('SELECT * FROM tool_connections').all()).results)
  const answered = `${r.status}\n${JSON.stringify([...r.headers])}\n${await r.clone().text()}`
  for (const [where, text] of Object.entries({ answered, lines, rows, console: consoleLines.join('\n') })) expect(text.includes(key), where).toBe(false)
  // A success is an empty 204; any refusal has a body that names a code from the API's own list and at most one listed reason.
  if (answer === 'ok') {
    expect(r.status).toBe(204)
    expect(await r.text()).toBe('')
  } else if (r.status !== 404) {
    expect(Object.keys((JSON.parse(await r.text()) as { error: Record<string, unknown> }).error).sort().every(k => k === 'code' || k === 'reason')).toBe(true)
  }
})
