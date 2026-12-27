// A tool call's arguments and result on its step's `turn_trace` row (`args`, `result`), for the trace's tool spans
// (trace-export.ts). Kept only while this brand exports traces, and gone with the row. Route 33 never reads them. A
// failed call's text is already on the row (`error_text`), so it is not kept twice.
import { capUtf8 } from '../../../shared/cap-utf8.ts'
import { scrubDeep, scrubSecrets } from '../../trace/scrub.ts'
import { TOOL_ERROR_MAX_BYTES } from './map-events.ts'

/** Most UTF-8 bytes of arguments and results one turn keeps: a turn's number of tool calls has no useful bound. */
export const TOOL_IO_TURN_MAX_BYTES = 256 * 1024

/** Each tool_use block's input in one SDK assistant message, by its id. */
export function toolInputs(message: Record<string, unknown>): Map<string, unknown> {
  const out = new Map<string, unknown>()
  const content = (message.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return out
  for (const b of content as ({ type?: unknown; id?: unknown; input?: unknown } | null)[]) {
    if (b?.type === 'tool_use' && typeof b.id === 'string' && b.input !== undefined) out.set(b.id, b.input)
  }
  return out
}

/** A call's input as text, with every field named like a credential replaced whole. */
export const argsText = (input: unknown, known: readonly string[]): string => JSON.stringify(scrubDeep(input, known))

/**
 * Keeps `text` on the call's step: scrubbed first (so a cap never leaves half a secret readable), then cut to the field's
 * cap and to the turn's room left, and marked when cut.
 */
export function keepToolIo(sql: SqlStorage, turnId: string, toolUseId: string, field: 'args' | 'result', text: string, known: readonly string[]): void {
  if (text === '') return
  const { used } = sql.exec<{ used: number }>(
    `SELECT COALESCE(SUM(COALESCE(LENGTH(CAST(json_extract(json, '$.args') AS BLOB)), 0)
      + COALESCE(LENGTH(CAST(json_extract(json, '$.result') AS BLOB)), 0)), 0) AS used FROM turn_trace WHERE turn_id = ?`, turnId).one()
  const room = Math.min(TOOL_ERROR_MAX_BYTES, TOOL_IO_TURN_MAX_BYTES - used)
  // With no room the text isn't scrubbed at all: only the mark says there was one.
  const clean = room > 0 ? scrubSecrets(text, known) : text
  const kept = capUtf8(clean, room)
  sql.exec(
    `UPDATE turn_trace SET json = json_set(json, '$.${field}', ?) WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ?`,
    kept === clean ? kept : `${kept} [cut]`, turnId, toolUseId,
  )
}
