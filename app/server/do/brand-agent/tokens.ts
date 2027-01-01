// Run tokens (p3-design section 5): the secret a turn's runner presents on every egress call. 32 random bytes,
// base64url; the BrandAgent keeps only its SHA-256 (hex) in `run_tokens`, never the token. A token lives 45 minutes
// (the runner ends a turn at 30), and its routes close in two steps: `model`, `mcp`, `files`, `audit` at the turn's
// terminal event or fence, `store` and `events` at `released` (section 4.2.8). Minted after the claim and before
// placement; never for an Inhouse principal (none submits a turn).
//
// A prestart token (`mintPrestart`) is the one other kind: minted when a person's page prepares a new chat, so its spare
// session's tool servers connect before the turn. It opens `mcp` only, for the list methods only (the egress refuses
// the rest, `listOnly`), as that one person in that one chat, for a spare's life; the turn's own token replaces it. A
// resumed spare's (`transcript`) also opens `store`, where the egress lets it read that chat's session (load and list its
// keys) and never append: the SDK loads a resumed transcript before it starts the CLI.
import { SPARE_LIFE_MS } from '../../../shared/protocol/spare.ts'

export type EgressRoute = 'model' | 'mcp' | 'store' | 'files' | 'events' | 'audit'
export const EGRESS_ROUTES: readonly EgressRoute[] = ['model', 'mcp', 'store', 'files', 'events', 'audit']

export interface RunGrant {
  turnId: string
  runId: string
  chatId: string
  memberId: string
  sessionId: string
  model: string
  sideModel: string
  /**
   * The helpers' model (Stage 1, N6), or null when the turn has no helpers. The egress allows it beside the two above.
   * A token read back always has it (null for none); a mint may leave it out (none).
   */
  subagentModel?: string | null
  expiresAtMs: number
  /**
   * The tools the person switched off for this message (`turns.connections_off_json`), by hub account id (`mcp:<slug>`,
   * `shopify:store`), which the hub neither lists nor runs for the turn. Absent: none. Never stored with the token: read from the turn on each check.
   */
  connectionsOff?: readonly string[]
  /**
   * The turn's request id (`turns.request_id`: the `/api` request that sent it, or the turn's own id), which the turn's
   * hub calls and outbox writes carry. Absent: a turn stored before it. Never stored with the token: read from the turn
   * on each check.
   */
  requestId?: string
  /**
   * The mode the turn runs in (`turns.picker_id`), whose switch its own model follows: two modes may run one model.
   * Absent: no turn has the token's id. Never stored with the token: read from the turn on each check.
   */
  pickerId?: string
  /**
   * The turn is a person's own message in their chat (`turns.source = 'person'`) and no job's step. Absent: anything
   * else (a job's step, the resume after an approval or a question, a task, a turn stored before the column). Never
   * stored with the token: read from the turn on each check.
   */
  personAsking?: true
  /**
   * The turn's session started with its list of connected tools in the top-level `system` (egress/tool-list.ts), so every
   * model call of it goes that way. Absent: as the CLI writes it. Never stored with the token: read from the chat's state
   * on each check.
   */
  toolListInSystem?: true
  /**
   * A prestart token's grant: its tool servers may connect and list their tools and do nothing else (no tool call, and
   * no route but `mcp`, or for a resumed spare's also `store`, read only). Its `turnId` and `runId` are its own (no turn
   * has them), its models empty.
   */
  listOnly?: true
}

/** `closed`: this route is closed for the turn (its other routes may still be open). */
export type TokenRefusal = 'unknown' | 'revoked' | 'expired' | 'closed'

export interface RunTokens {
  /** 32 random bytes; stores the SHA-256 only. Returns the token, which goes to the runner and nowhere else. */
  mint(grant: Omit<RunGrant, 'expiresAtMs'>, nowMs: number): Promise<string>
  /**
   * A prestart token for one person's spare in one chat (`listOnly`, `PRESTART_TOKEN_TTL_MS`). `transcript`: a resumed
   * spare's, which may also read that chat's session `sessionId` from the store. Returns the token.
   */
  mintPrestart(grant: Pick<RunGrant, 'chatId' | 'memberId' | 'sessionId'>, nowMs: number, transcript?: boolean): Promise<string>
  check(tokenHash: string, route: EgressRoute, nowMs: number): RunGrant | { refused: TokenRefusal }
  closeRoutes(turnId: string, routes: EgressRoute[], why: string): void
  revokeTurn(turnId: string, why: string): void
  revokeMember(memberId: string, why: string): void
  revokeAll(why: string): void
  /** Revokes one attempt's token (a turn fenced while its token was minted; a placement retry's old token). */
  revokeToken(tokenHash: string, why: string): void
  /** Deletes rows expired more than `RUN_TOKEN_KEEP_MS` before `nowMs` (the table never grows without bound). */
  prune(nowMs: number): void
}

/** How long a token lives (CHOICE, Fable: above the runner's 30-minute turn). */
export const RUN_TOKEN_TTL_MS = 45 * 60_000
/** How long a prestart token lives: a spare's own life (its tool servers connect at its start-up, within it). */
export const PRESTART_TOKEN_TTL_MS = SPARE_LIFE_MS
/** How long an expired token's row is kept (its refusal stays `expired`, not `unknown`, for a day of logs). */
export const RUN_TOKEN_KEEP_MS = 24 * 60 * 60_000

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A token's SHA-256 as lowercase hex: what the table keys on and what the egress sends `checkRunToken`. */
export async function hashRunToken(token: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
}

/** The table, created if absent (additive, so it runs on every start). */
export function createRunTokensTable(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS run_tokens (
    token_hash TEXT PRIMARY KEY, turn_id TEXT NOT NULL, run_id TEXT NOT NULL, chat_id TEXT NOT NULL, member_id TEXT NOT NULL,
    session_id TEXT NOT NULL, model TEXT NOT NULL, side_model TEXT NOT NULL, subagent_model TEXT, routes_open TEXT NOT NULL,
    issued_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, revoked_at_ms INTEGER, revoke_reason TEXT)`)
  // `subagent_model` on a table that predates it (NULL on an older token: no helper model allowed).
  const have = sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('run_tokens')").toArray().map(r => r.name)
  if (!have.includes('subagent_model')) sql.exec('ALTER TABLE run_tokens ADD COLUMN subagent_model TEXT')
  // `list_only` likewise (NULL on every run's token: 1 only on a prestart token).
  if (!have.includes('list_only')) sql.exec('ALTER TABLE run_tokens ADD COLUMN list_only INTEGER')
  sql.exec('CREATE INDEX IF NOT EXISTS run_tokens_turn ON run_tokens(turn_id)')
  sql.exec('CREATE INDEX IF NOT EXISTS run_tokens_member ON run_tokens(member_id)')
}

type Row = {
  turn_id: string; run_id: string; chat_id: string; member_id: string; session_id: string; model: string; side_model: string
  subagent_model: string | null; routes_open: string; expires_at_ms: number; revoked_at_ms: number | null; list_only: number | null
}

/** `routes_open` holds the open routes as `,model,mcp,…,` so one route is found as `,route,`. */
const routeList = (routes: readonly EgressRoute[]) => `,${routes.join(',')},`

/** The run tokens over the BrandAgent's SQLite. `now` stamps revocations (the interface's revokes take no time). */
export function createRunTokens(sql: SqlStorage, now: () => number): RunTokens {
  createRunTokensTable(sql)
  const revoke = (where: string, why: string, ...args: (string | number)[]) =>
    void sql.exec(`UPDATE run_tokens SET revoked_at_ms = ?, revoke_reason = ? WHERE revoked_at_ms IS NULL${where}`, now(), why, ...args)
  const insert = async (grant: Omit<RunGrant, 'expiresAtMs'>, routes: readonly EgressRoute[], listOnly: boolean, nowMs: number, ttlMs: number) => {
    const token = base64url(crypto.getRandomValues(new Uint8Array(32)))
    const hash = await hashRunToken(token)
    sql.exec(
      `INSERT INTO run_tokens (token_hash, turn_id, run_id, chat_id, member_id, session_id, model, side_model, subagent_model,
        routes_open, list_only, issued_at_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      hash, grant.turnId, grant.runId, grant.chatId, grant.memberId, grant.sessionId, grant.model, grant.sideModel, grant.subagentModel ?? null,
      routeList(routes), listOnly ? 1 : null, nowMs, nowMs + ttlMs,
    )
    return token
  }
  return {
    mint: (grant, nowMs) => insert(grant, EGRESS_ROUTES, false, nowMs, RUN_TOKEN_TTL_MS),
    mintPrestart(grant, nowMs, transcript = false) {
      // Ids of its own, which no turn's revoke or route close can name, and no model.
      const id = `prestart-${crypto.randomUUID()}`
      return insert({ ...grant, turnId: id, runId: id, model: '', sideModel: '' }, transcript ? ['mcp', 'store'] : ['mcp'], true, nowMs, PRESTART_TOKEN_TTL_MS)
    },
    check(tokenHash, route, nowMs) {
      const row = sql.exec<Row>(
        `SELECT turn_id, run_id, chat_id, member_id, session_id, model, side_model, subagent_model, routes_open, expires_at_ms, revoked_at_ms,
          list_only FROM run_tokens WHERE token_hash = ?`, tokenHash,
      ).toArray()[0]
      if (!row) return { refused: 'unknown' }
      if (row.revoked_at_ms !== null) return { refused: 'revoked' }
      if (nowMs >= row.expires_at_ms) return { refused: 'expired' }
      if (!row.routes_open.includes(`,${route},`)) return { refused: 'closed' }
      return {
        turnId: row.turn_id, runId: row.run_id, chatId: row.chat_id, memberId: row.member_id, sessionId: row.session_id,
        model: row.model, sideModel: row.side_model, subagentModel: row.subagent_model, expiresAtMs: row.expires_at_ms,
        ...(row.list_only === 1 ? { listOnly: true as const } : {}),
      }
    },
    closeRoutes(turnId, routes, _why) {
      const rows = sql.exec<{ token_hash: string; routes_open: string }>('SELECT token_hash, routes_open FROM run_tokens WHERE turn_id = ?', turnId).toArray()
      for (const r of rows) {
        const open = EGRESS_ROUTES.filter(x => r.routes_open.includes(`,${x},`) && !routes.includes(x))
        sql.exec('UPDATE run_tokens SET routes_open = ? WHERE token_hash = ?', routeList(open), r.token_hash)
      }
    },
    revokeTurn(turnId, why) { revoke(' AND turn_id = ?', why, turnId) },
    revokeMember(memberId, why) { revoke(' AND member_id = ?', why, memberId) },
    revokeAll(why) { revoke('', why) },
    revokeToken(tokenHash, why) { revoke(' AND token_hash = ?', why, tokenHash) },
    prune(nowMs) { sql.exec('DELETE FROM run_tokens WHERE expires_at_ms < ?', nowMs - RUN_TOKEN_KEEP_MS) },
  }
}
