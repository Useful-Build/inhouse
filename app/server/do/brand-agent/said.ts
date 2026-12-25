// What the person typed, for a call that writes to memory and comes from them alone: the turn is their own message, with
// no file and no quote in it (a Slack message's quote is the thread's earlier lines), and nothing from outside was read in
// it before the call. Outside is every tool but Inhouse's own memory tools and a tool lookup that names only Inhouse's own
// tools: a tool not known here counts as outside. So does a message that starts with "/" or names a path with "@", which
// stands for text the person didn't type. An admin's team rule counts at once only then, and only when that message
// carries the rule: what an earlier turn read is no part of it (mcp/tools/memory/store.ts `typed`, typed.ts).
//
// Read from the runner's audit records, which name every tool call of the turn, built-in ones too, before the call runs.
// Most are sent in the background, in order; a call that writes to memory waits until its own is stored
// (shared/protocol/writes.ts `waitsForRecord`), so when its record comes, the record of every read before it is here.
// That is when it is decided, so a read beside or after the call changes nothing for it. A record missing before it (`n`
// skips one) or a call whose own isn't here yet: not the person's alone. Server and runner ship together.
//
// Kept on the turn's own row (`turns.read_json`), and only for a turn that can be somebody's own message.
import type { AuditEntry } from '../../../shared/protocol/index.ts'
import { INHOUSE_TOOL_PREFIX, MEMORY_READ_TOOLS, MEMORY_WRITE_TOOLS } from '../../../shared/protocol/writes.ts'

/** What the turn's records have said so far. `alone`: the memory writes that came from the person alone, not asked about yet. */
interface ReadSoFar { next: number; outside: boolean; alone: string[] }
type Row = { read_json: string | null; text: string; quote: string | null; attachments_json: string }

const ownTurn = (sql: SqlStorage, turnId: string): Row | undefined => sql.exec<Row>(
  "SELECT read_json, text, quote, attachments_json FROM turns WHERE turn_id = ? AND source = 'person' AND job_id IS NULL", turnId,
).toArray()[0]
const keep = (sql: SqlStorage, turnId: string, read: ReadSoFar) => sql.exec('UPDATE turns SET read_json = ? WHERE turn_id = ?', JSON.stringify(read), turnId)

/** A message the agent's session may read as more than its words: a command, or a file by its path. */
const standsForMore = (text: string) => /^\s*\/|(?<![\p{L}\p{N}])@\S/u.test(text)
/** A tool lookup by exact name, of Inhouse's own tools only: it shows their definitions, which are ours. */
function looksUpOwnTools(entry: AuditEntry): boolean {
  if (entry.toolName !== 'ToolSearch') return false
  const input = entry.input as { cut?: unknown; value?: { query?: unknown } | null } | null | undefined
  const query = input?.cut === false ? input.value?.query : undefined
  if (typeof query !== 'string' || !query.startsWith('select:')) return false
  return query.slice('select:'.length).split(',').every(name => name.trim().startsWith(INHOUSE_TOOL_PREFIX))
}

/** Takes in one audit record of the turn, its `n`th (each try of the turn counts from 0). */
export function noteToolCall(sql: SqlStorage, turnId: string, n: number, entry: AuditEntry): void {
  const row = ownTurn(sql, turnId)
  if (row === undefined) return
  const read: ReadSoFar = row.read_json === null ? { next: 0, outside: row.quote !== null || row.attachments_json !== '[]' || standsForMore(row.text), alone: [] } : JSON.parse(row.read_json) as ReadSoFar
  if (n > read.next) read.outside = true
  read.next = n === 0 ? 1 : Math.max(read.next, n + 1)
  const id = entry.toolUseId
  if (MEMORY_WRITE_TOOLS.has(entry.toolName)) {
    if (!read.outside && entry.decision === 'allow' && entry.agentId === null && id !== undefined && !read.alone.includes(id)) read.alone.push(id)
  } else if (!MEMORY_READ_TOOLS.has(entry.toolName) && !looksUpOwnTools(entry)) read.outside = true
  keep(sql, turnId, read)
}

/** What the person typed, when this memory write came from them alone; else null. Given once: the same call sent again is not it. */
export function saidAlone(sql: SqlStorage, turnId: string, toolUseId: string): string | null {
  const row = ownTurn(sql, turnId)
  if (row === undefined || row.read_json === null) return null
  const read = JSON.parse(row.read_json) as ReadSoFar
  if (!read.alone.includes(toolUseId)) return null
  keep(sql, turnId, { ...read, alone: read.alone.filter(id => id !== toolUseId) })
  return row.text
}
