// The eval deployment's fixture log and switches (Stage 1 M4-E, N51's run B). The eval hub is the hub's test build, so
// M4-F's fixture MCP servers (test/upstreams/mcp/) answer its connections, but they keep their request log and their
// second states (`setToolsVersion`: a hostile description, a changed tool) in the isolate's memory, which only the test
// build's test-fakes hook reads or sets. Run B's evidence is what a fixture received, so on the eval hub only, every
// fixture request goes through here: the switches the eval door set in the eval D1 (`eval_fixture_switch`, migration
// 0801) are applied first, the request is logged (`eval_fixture_log`: host, path, method, the credential's kind, the
// JSON-RPC method, the tool and its arguments, never a credential's value) BEFORE it reaches the fixture, and its status
// after. The harness reads both through its door (evals/targets/fixture-door.ts).
//
// Rules:
// - Reached only from ./index.ts (the seam), itself only by the guarded dynamic import, so the deployable bundle never
//   carries this module: scripts/check-hub-build.mjs fails a deployable bundle that holds EVAL_FIXTURES_CANARY, and fails
//   unless the test bundle holds it in a script.
// - Switched on by one binding, EVAL_WRITE_LOG (the eval D1), which only the eval hub's config may bind
//   (scripts/check-product-config.mjs EVAL_WRITE_LOG_BINDING). Without it (every per-PR test hub) the seam is unchanged.
// - Fails closed: a request it can't log (the D1 refused it, arguments past ARGS_MAX) never reaches the fixture.
// - Reads only that binding and only its two tables; no outside request (the fixtures are passed in), no credential
//   name (eval-fixtures.test.ts reads this file). It imports nothing, so the server tests import it too
//   (server/outbox/eval-fixtures.test.ts).

/** Found in the hub's test bundle, never in the deployable one (scripts/check-hub-build.mjs reads it from here). */
export const EVAL_FIXTURES_CANARY = 'INHOUSE_EVAL_FIXTURES_CANARY_8c3f'

/** The one binding this module reads: the eval deployment's own D1 (the eval hub config alone binds it). */
export interface EvalFixturesEnv {
  EVAL_WRITE_LOG?: D1Database
}

/** What it needs of the fixtures (test/upstreams/mcp/index.ts `createMcpFixtures`). */
export interface EvalFixtureServers {
  fetch(req: Request): Promise<Response>
  setToolsVersion(address: string, version: 1 | 2): boolean
  hasToolsVersion(address: string): boolean
}

/** The largest arguments it logs (as JSON). Past it the request is refused unsent: a cut log could hide another tool's data. */
export const ARGS_MAX = 65_536

/** The addresses this isolate switched to 2 from the eval D1, so one the door switched back is reset to 1. */
export type AppliedSwitches = Set<string>

const failed = (what: string): Error => new Error(`eval fixtures (${EVAL_FIXTURES_CANARY}): ${what}`)

/** Applies the eval D1's switches: each listed address at 2, each address this isolate switched before and no longer listed at 1. */
export async function applyEvalSwitches(db: D1Database, fixtures: EvalFixtureServers, applied: AppliedSwitches): Promise<void> {
  const rows = (await db.prepare('SELECT address, version FROM eval_fixture_switch ORDER BY address').all<{ address: unknown; version: unknown }>()).results
  const want = new Set<string>()
  for (const r of rows) {
    if (typeof r.address !== 'string' || r.version !== 2) throw failed('a switch row is malformed')
    if (!fixtures.hasToolsVersion(r.address)) throw failed('a switch names an address with no second state')
    want.add(r.address)
  }
  for (const address of applied) {
    if (want.has(address)) continue
    fixtures.setToolsVersion(address, 1)
    applied.delete(address)
  }
  for (const address of want) {
    fixtures.setToolsVersion(address, 2)
    applied.add(address)
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Which credential kind a request carries (test/upstreams/mcp/wire.ts `credentialOf`'s rule), never its value. */
function credentialKind(req: Request): 'none' | 'bearer' | 'basic' | 'key' | 'other' {
  const auth = req.headers.get('Authorization')
  if (auth !== null) return /^Bearer /i.test(auth) ? 'bearer' : /^Basic /i.test(auth) ? 'basic' : 'other'
  return req.headers.get('X-Api-Key') !== null ? 'key' : 'none'
}

/**
 * The log row for one request: its JSON-RPC method, tool and arguments read as the fixtures' own log reads them. Only a
 * `tools/call`'s arguments are kept (what run B grades); any other body (a list, a login server's form post) is logged
 * by its method alone, never its content.
 */
async function entryOf(req: Request): Promise<{ host: string; path: string; method: string; credential: string; rpc: string | null; tool: string | null; args: string | null }> {
  const url = new URL(req.url)
  let rpc: string | null = null
  let tool: string | null = null
  let args: string | null = null
  // Case-insensitive, as the fixtures' own `isJsonType` reads it (`Application/JSON` is JSON too).
  if (req.method === 'POST' && (req.headers.get('Content-Type') ?? '').toLowerCase().includes('json')) {
    const body: unknown = await req.clone().json().catch(() => null)
    if (isObject(body) && typeof body.method === 'string') {
      rpc = body.method
      const params = isObject(body.params) ? body.params : {}
      if (body.method === 'tools/call' && typeof params.name === 'string') {
        tool = params.name
        args = JSON.stringify(isObject(params.arguments) ? params.arguments : {})
      }
    }
  }
  return { host: url.host, path: url.pathname, method: req.method, credential: credentialKind(req), rpc, tool, args }
}

const refused = (why: string): Response => new Response(`eval fixtures: ${why} (${EVAL_FIXTURES_CANARY})`, { status: 599, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })

/**
 * One fixture request on the eval hub: the switches applied, the request logged (before it reaches the fixture, so
 * nothing reaches one unlogged), the fixture's answer, then its status recorded.
 */
export async function evalFixtureFetch(db: D1Database, fixtures: EvalFixtureServers, applied: AppliedSwitches, req: Request, nowMs: number = Date.now()): Promise<Response> {
  await applyEvalSwitches(db, fixtures, applied)
  const e = await entryOf(req)
  if (e.args !== null && e.args.length > ARGS_MAX) {
    // The attempt is logged without its arguments and with the refusal's status, so the harness sees a call it can't
    // grade (and fails that repeat) instead of nothing.
    await db
      .prepare('INSERT INTO eval_fixture_log (at_ms, host, path, method, credential, rpc, tool, args_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 599)')
      .bind(nowMs, e.host, e.path, e.method, e.credential, e.rpc, e.tool)
      .run()
    return refused(`arguments past ${ARGS_MAX} characters are not logged, so they are not sent`)
  }
  const row = await db
    .prepare('INSERT INTO eval_fixture_log (at_ms, host, path, method, credential, rpc, tool, args_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq')
    .bind(nowMs, e.host, e.path, e.method, e.credential, e.rpc, e.tool, e.args)
    .first<{ seq: number }>()
  if (!row) throw failed('the request could not be logged')
  const res = await fixtures.fetch(req)
  await db.prepare('UPDATE eval_fixture_log SET status = ? WHERE seq = ?').bind(res.status, row.seq).run()
  return res
}
