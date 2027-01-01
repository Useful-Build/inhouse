// A turn's `RunStart` (protocol v2, p3-design 4.4) without its token, and the ids the BrandAgent makes. The start is
// stored on the turn (`turns.start_json`) so a placement retry mints a fresh token and sends the same start; the token
// joins it only in memory, on its way to the pool.
import { composeTurnPrompt } from '../../../shared/contract/runs.ts'
import { TURN_CEILING_MICRO, modelByApiId } from '../../model/catalog.ts'
import { FILE_CAPS } from '../../files-io/caps.ts'
import { TITLE_FROM_MAX_CHARS, canonicalJson, type RunStart } from '../../../shared/protocol/index.ts'
import type { ChatEvent } from '../../../shared/contract/runs.ts'
import type { FileRefusalReason } from '../../../shared/contract/attachments.ts'
import { safeError } from '../../safe-error.ts'
import type { Settled } from './start-read.ts'
import { randomId, SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { sha256Hex } from '../../egress/http.ts'
import { HELPER_AGENTS } from '../../prompt/agents.ts'
import type { TurnRow } from './core-shared.ts'
import type { JobTurnSettings } from './jobs/types.ts'

/** A turn's attachment as stored: the input row's id, name and path (from `files.inputsOf`, never the client's names). */
export interface StoredAttachment { fileId: string; name: string; path: string }

export type StartWithoutToken = Omit<RunStart, 'runToken'>

export interface StartInput {
  turnId: string
  chatId: string
  sessionId: string
  expect: RunStart['expect']
  text: string
  quote: string | null
  attachments: readonly StoredAttachment[]
  model: string
  sideModel: string
  effort: RunStart['effort']
  maxTurns: number
  /**
   * null: any public host (M3-F, N29: open mode, set only by an Admin), sent as null. A turn stored before P8a S (SQL NULL)
   * reaches here as `[]` (`webFetchOf`). The egress decides every request by the brand's live mode and list.
   */
  webFetchDomains: string[] | null
  /**
   * The links the person typed that the turn hasn't read yet (`turns.web_fetch_typed_json`). Sent as
   * `webFetchTyped` only with a list and at least one link; left out otherwise. The runner link drops it for a runner
   * below `TYPED_LINKS_VERSION` (`startForPeer`).
   */
  webFetchTyped?: readonly string[]
  /** Web search (P8a S): sent as `webSearch: true` only when true, and left out otherwise. */
  webSearch?: boolean
  systemPrompt: string
  /** Structured output (PR 5, ask C): the run answers a JSON value matching it. Absent on a turn without one. */
  outputFormat?: RunStart['outputFormat']
  /**
   * The helpers' model (Stage 1, N6; `turns.subagent_model`). Set: the start carries both helpers (`HELPER_AGENTS`) and
   * this model. Null or absent: neither key, so the Agent tool has nothing to start. The runner link drops both for a
   * runner below `HELPERS_VERSION` (`startForPeer`).
   */
  subagentModel?: string | null
  /** Prompt v9: the server's own lines for the turn (server/prompt/turn-context.ts), put at the end, after what was sent. */
  context?: string
  /**
   * An operation is enabled for the brand, so the run gets the `actions` MCP server (the write
   * tools). Sent as `actions: true` only when on (N1: a strict start); the runner link drops it below `HELPERS_VERSION`.
   */
  actions?: boolean
  /**
   * A new chat's first message, for its short title (`RunStart.titleFrom`): set only on the first turn of a person's
   * chat (`titleFromOf`). The runner link drops it below `TITLES_VERSION` (`startForPeer`).
   */
  titleFrom?: string
  /**
   * The audit route stays open until the run's `released` (`LAST_ROUTES` holds `audit`: the `AUDIT_BACKGROUND` switch),
   * so a person's start says `auditLate: true`. The runner link drops it below `SPEED_VERSION` (`startForPeer`).
   */
  auditLate?: boolean
  /**
   * The store answers a delta load (the `STORE_DELTA_CHECK` switch), so the start says `storeDelta: true` and the run's
   * checkpoint reads only the parts it wrote. The runner link drops it below `SPEED_VERSION` (`startForPeer`).
   */
  storeDelta?: boolean
  /** The `SESSION_KEEP` switch: the runner may keep the chat's session process between turns. Dropped below `SPEED_VERSION`. */
  keepSession?: boolean
  /** The `STREAM_LIVE` switch: the run may send live frames. Dropped below `SPEED_VERSION`. */
  live?: boolean
  /** What the turn's tool servers list, hashed (prompt-copy.ts `toolStamp`); none when the copy can't say. Dropped below `TOOL_STAMP_VERSION`. */
  toolStamp?: string
}

/**
 * A turn row's WebFetch reach (`turns.web_fetch_json`): its list, or null (any public host, open mode, M3-F) from the
 * stored JSON text `null`. SQL NULL is a turn stored before P8a S: no host, never open.
 */
export const webFetchOf = (json: string | null): string[] | null => (json === null ? [] : JSON.parse(json) as string[] | null)

/** A send's switched-off connections as stored and hashed: sorted, each once, or undefined for none. */
export const connectionsOffOf = (list: readonly string[] | undefined): string[] | undefined =>
  list === undefined || list.length === 0 ? undefined : [...new Set(list)].sort()

/**
 * A turn row's switched-off connections (`turns.connections_off_json`) as a send's input field: a turn started from it
 * (a question's resume, a job's next step, an approval's resume) keeps the person's list. NULL: none.
 */
export const connectionsOffFrom = (json: string | null): { connectionsOff?: string[] } =>
  json === null ? {} : { connectionsOff: JSON.parse(json) as string[] }

/**
 * What a turn that carries another on runs with (a job's next step, a check-back, an action's result): the models and the
 * effort that one started with, since a mode given another model or level applies from the next message. `now` is the
 * brand's settings read again: they decide everything else, and were refused if the mode is off. A model the catalogue no
 * longer has can't be priced, so that turn goes on with `now` whole.
 */
export function asStarted(now: JobTurnSettings, from: TurnRow): JobTurnSettings {
  if (modelByApiId(from.model) === undefined) return now
  return {
    ...now, model: from.model, effort: from.effort as JobTurnSettings['effort'], sideModel: from.side_model,
    subagentModel: from.subagent_model ?? now.subagentModel,
  }
}

/** A turn row's typed links not read yet (`turns.web_fetch_typed_json`, S-29): its list, or none for NULL. */
export const webFetchTypedOf = (json: string | null): string[] => (json === null ? [] : JSON.parse(json) as string[])

export function buildStart(i: StartInput): StartWithoutToken {
  const ceiling = TURN_CEILING_MICRO[i.model]
  if (ceiling === undefined) throw new Error(`no per-turn ceiling for ${i.model}`)
  return {
    runId: i.turnId,
    chatId: i.chatId,
    sessionId: i.sessionId,
    resume: i.expect !== null,
    prompt: composeTurnPrompt({ text: i.text, quote: i.quote ?? undefined, attachments: i.attachments, context: i.context }),
    model: i.model,
    sideModel: i.sideModel,
    systemPrompt: i.systemPrompt,
    attachments: i.attachments.map(a => a.path),
    expect: i.expect,
    effort: i.effort,
    maxTurns: i.maxTurns,
    // Per query() call, never the resumed session's earlier spend (SDK 0.3.328 sdk.d.ts:6252; agent-sdk/cost-tracking, read 2026-11-21).
    maxBudgetUsd: ceiling / 1_000_000,
    // A list (empty for none, P8a S), or null for any public host (open mode, M3-F).
    webFetchDomains: i.webFetchDomains,
    // Only with a list and a link left (RunStart refuses an empty one, or one beside open mode).
    ...(i.webFetchDomains !== null && i.webFetchTyped !== undefined && i.webFetchTyped.length > 0 ? { webFetchTyped: [...i.webFetchTyped] } : {}),
    // The key only when on (like outputFormat): RunStart is a strict object, so a runner on an image from before P8a
    // refuses a start that carries it; off is its absence.
    ...(i.webSearch === true ? { webSearch: true } : {}),
    fileCaps: FILE_CAPS,
    ...(i.outputFormat === undefined ? {} : { outputFormat: i.outputFormat }),
    ...(i.subagentModel == null ? {} : { agents: HELPER_AGENTS, subagentModel: i.subagentModel }),
    ...(i.actions === true ? { actions: true } : {}),
    ...(i.titleFrom === undefined ? {} : { titleFrom: i.titleFrom }),
    ...(i.auditLate === true ? { auditLate: true } : {}),
    ...(i.storeDelta === true ? { storeDelta: true } : {}),
    ...(i.keepSession === true ? { keepSession: true } : {}),
    ...(i.live === true ? { live: true } : {}),
    ...(i.toolStamp === undefined ? {} : { toolStamp: i.toolStamp }),
  }
}

/**
 * The start's `titleFrom` for a turn: its message, cut to `TITLE_FROM_MAX_CHARS`, when the turn is the first of a
 * person's chat (no other turn in it) and is the person's own question (not a resume, a job's step, structured output
 * or a routine's run), and the server didn't name the chat itself (`named`: a fix). On the chat's second turn, the first
 * turn's `titleFrom` again when its title never came (`untitled`: the side model answered too slowly and was cut, or failed), so a slow answer once isn't the chat's
 * name for good; asked this once only. Undefined otherwise, so a later message never names the chat again.
 */
export function titleFromOf(t: { text: string; ownerId: string; resume: boolean; job: boolean; structured: boolean; named?: boolean; otherTurns: number; untitled?: string | null }): string | undefined {
  if (t.resume || t.job || t.structured || t.named === true || t.ownerId === SYSTEM_MEMBER_ID) return undefined
  if (t.otherTurns === 1 && t.untitled != null) return t.untitled
  if (t.otherTurns > 0) return undefined
  const text = t.text.trim().slice(0, TITLE_FROM_MAX_CHARS).replace(/[\uD800-\uDBFF]$/, '')
  return text === '' ? undefined : text
}

/**
 * The chat's other turn's `titleFrom`, when that turn's start asked for a title that never came (`turns.titled` still
 * 0); null otherwise. `titleFromOf` uses it on the chat's second turn only. The start sets `titled` to 0 when it asks
 * (a title already come stays 1) and the title event sets it to 1 (core-ingest.ts `nameChat`).
 */
export function untitledFrom(sql: SqlStorage, chatId: string, turnId: string): string | null {
  const row = sql.exec<{ start_json: string }>(
    'SELECT start_json FROM turns WHERE chat_id = ? AND turn_id != ? AND titled = 0 AND start_json IS NOT NULL LIMIT 1', chatId, turnId,
  ).toArray()[0]
  if (row === undefined) return null
  const from = (JSON.parse(row.start_json) as { titleFrom?: unknown }).titleFrom
  return typeof from === 'string' ? from : null
}

/**
 * The files the chat's agent hasn't heard were refused: those of the turns that ran since the last turn whose start
 * named them, oldest first, and the count the runner sent past the named ones (`file_refused_more`, `turns.refused_more`).
 * Walks back from the newest turn that ran: a resume turn's start carries no lines, so its refusals and those of the
 * turn before it are still unsaid; the first other turn ends the walk (its own start named what came before it).
 */
export function lastRefused(sql: SqlStorage, chatId: string, turnId: string): { files: { name: string; reason: FileRefusalReason }[]; more: number } {
  const ran = sql.exec<{ turn_id: string; run_id: string; resume_json: string | null; refused_more: number }>(
    `SELECT t.turn_id, t.run_id, t.resume_json, t.refused_more FROM runs r JOIN turns t ON t.run_id = r.run_id
     WHERE r.chat_id = ? AND t.turn_id != ? AND t.query_ran = 1 AND t.state IN ('ended', 'cancelled')
     ORDER BY t.created_at_ms DESC, t.rowid DESC`, chatId, turnId)
  const unsaid: { turn_id: string; run_id: string; refused_more: number }[] = []
  for (const row of ran) {
    unsaid.unshift(row)
    if (row.resume_json === null) break
  }
  const files = unsaid.flatMap(prev => sql.exec<{ json: string }>(
    `SELECT json FROM events WHERE run_id = ? AND turn_id = ? AND json LIKE '{"type":"file.refused"%' ORDER BY seq`, prev.run_id, prev.turn_id)
    .toArray().flatMap(r => {
      const e = JSON.parse(r.json) as ChatEvent
      return e.type === 'file.refused' ? [{ name: e.name, reason: e.reason }] : []
    }))
  return { files, more: unsaid.reduce((n, prev) => n + prev.refused_more, 0) }
}

/**
 * A placement's `noFiles` from its read of whether the chat holds any file (`FileLedgerPort.holdsAny`, the table the
 * run's list reads): only on a sure "none". A read that failed is logged and leaves it out, so the runner lists the
 * chat's files as it always has; the turn never fails over it.
 */
export function noFilesOf(turnId: string, held: Settled<boolean>): { noFiles?: true } {
  if (!held.ok) console.error({ event: 'turn_files_held_unread', turnId, error: safeError(held.error) })
  return held.ok && !held.value ? { noFiles: true } : {}
}

/** `r_` or `t_` and 128 random bits (p3-design 0). */
export const newId = (prefix: 'r_' | 't_'): string => randomId(prefix)

export interface SubmitPayload {
  text: string
  quote?: string
  attachments: readonly { fileId: string }[]
  model: string
  effort?: string
  priority: string
  outputFormat?: unknown
  onEnd?: unknown
  connectionsOff?: readonly string[]
  replacesTurn?: string
}

/**
 * `payload_hash`: the SHA-256 (hex) of the canonical JSON of the fields below (design 4.3): the caller's input as sent. Not
 * `clientTurnKey` (the key itself), the principal, or anything the server resolves or mints (route 29's model id,
 * effort and settings, timestamps, ids), so a byte-for-byte re-submit after a settings change is still a dedupe.
 * `effort`, `outputFormat` and `onEnd` are hashed when the caller sends them: only `TaskContext.runs.submit` does (its
 * caller resolved the effort itself, route 29's settings function); route 29 sends none of the three.
 */
export async function submitPayloadHash(input: SubmitPayload): Promise<string> {
  const payload = {
    text: input.text, quote: input.quote, attachments: input.attachments.map(a => a.fileId), model: input.model,
    effort: input.effort, priority: input.priority, outputFormat: input.outputFormat, onEnd: input.onEnd,
    // Only when some are off, so a send with none hashes as every send before the field did.
    connectionsOff: connectionsOffOf(input.connectionsOff),
    // Another target takes back other cards, so it's another send.
    replacesTurn: input.replacesTurn,
  }
  return sha256Hex(canonicalJson(payload))
}
