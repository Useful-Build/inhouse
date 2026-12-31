// A tool call's arguments and result on its step's `turn_trace` row (`args`, `result`), for the trace's tool spans
// (trace-export.ts). Kept only while this brand exports traces, and gone with the row. Route 33 never reads them. A
// failed call's text is already on the row (`error_text`), so it is not kept twice.
import { capUtf8 } from '../../../shared/cap-utf8.ts'
import { answersCustomerDetails } from '../../../shared/packs/installed.ts'
import { scrubDeep, scrubSecrets } from '../../trace/scrub.ts'
import { TOOL_ERROR_MAX_BYTES } from './map-events.ts'

/** Most UTF-8 bytes of arguments and results one turn keeps: a turn's number of tool calls has no useful bound. */
export const TOOL_IO_TURN_MAX_BYTES = 256 * 1024
/** Each string is cut to this before the scrubber reads it: one large value must not be read whole for what is kept. */
const SCRUB_INPUT_MAX_BYTES = TOOL_ERROR_MAX_BYTES * 8

/**
 * Whether a tool's arguments and result may be kept at all: never those of a read that answers customer details (its
 * arguments name the customer, its result is their name and email), whoever reads traces.
 */
export const keepsToolIo = (tool: string): boolean => !answersCustomerDetails(tool)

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

/**
 * Keeps a call's input (as JSON text) or its result's text on the call's step: scrubbed before the final cut (so it never
 * leaves half a secret readable), cut to the field's cap and to the turn's room left, and marked when anything was cut.
 */
export function keepToolIo(sql: SqlStorage, turnId: string, toolUseId: string, field: 'args' | 'result', value: unknown, known: readonly string[]): void {
  if (value === '') return
  const { used } = sql.exec<{ used: number }>(
    `SELECT COALESCE(SUM(COALESCE(LENGTH(CAST(json_extract(json, '$.args') AS BLOB)), 0)
      + COALESCE(LENGTH(CAST(json_extract(json, '$.result') AS BLOB)), 0)), 0) AS used FROM turn_trace WHERE turn_id = ?`, turnId).one()
  const room = Math.min(TOOL_ERROR_MAX_BYTES, TOOL_IO_TURN_MAX_BYTES - used)
  // With no room nothing is scrubbed: only the mark says there was something.
  let kept = ''
  let cut = true
  if (room > 0) {
    cut = false
    const head = (_key: string, v: unknown) => {
      if (typeof v !== 'string') return v
      const start = capUtf8(v, SCRUB_INPUT_MAX_BYTES)
      cut ||= start !== v
      return start
    }
    const short = JSON.parse(JSON.stringify(value, head)) as unknown
    // `scrubDeep` replaces every field of an input that is named like a credential, whole.
    const clean = field === 'result' ? scrubSecrets(short as string, known) : JSON.stringify(scrubDeep(short, known))
    kept = capUtf8(clean, room)
    cut ||= kept !== clean
  }
  sql.exec(
    `UPDATE turn_trace SET json = json_set(json, '$.${field}', ?) WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.id') = ?`,
    cut ? `${kept} [cut]` : kept, turnId, toolUseId,
  )
}
