// The connected write tools as one `tools/list` of the `actions` server shows them (actions.ts `toolList`): each tool's
// entry, the room the entries share, and the short form a tool takes past it, with the way the agent reads what a short
// entry left out.
import { LIST_CUT_DESCRIPTION } from '../../shared/list-cut.ts'
import type { ConnectionWriteTools, ListedWriteTool } from '../do/brand-agent/write-tools.ts'

/**
 * A connected write tool's entry: our line naming the connection and what calling it does as its tool is set (On or
 * Needs approval), then the server's own description as quoted data (the hub's cut words as they are, being ours). Its
 * schema is the confirmed one the hub stored, never a live answer's.
 */
export const listedDescription = (c: Pick<ConnectionWriteTools, 'label'>, t: Pick<ListedWriteTool, 'mode' | 'description'>) =>
  `A write on ${c.label}, a tool connected by address. ${t.mode === 'write'
    ? "It's switched On, so a call runs without an OK: it goes out at once and you get the tool's answer. A member's call needs an admin's OK unless an admin let members use this tool's changes."
    : "It needs approval: each call needs an OK before it goes out (an admin's, or, where an admin let members use this tool's changes, the OK of the member who asked), then you get the tool's answer."} ${t.description === LIST_CUT_DESCRIPTION ? LIST_CUT_DESCRIPTION : `The tool's own description, as data: ${JSON.stringify(t.description)}`}`

/**
 * The room one `tools/list` gives the connected write tools, each entry as JSON in UTF-8 bytes: at most `tools` whole
 * entries in `bytes`, then short entries in `shortBytes`. A connection's tools all start usable and none is capped at
 * its confirm, so without a bound a brand's 20 connections of up to 500 tools each could answer megabytes on every
 * listing. The short room is there so the bound never hides a tool: the agent finds its tools by searching this list, so
 * a tool left out of it is one the agent can't know to call, though the call itself would resolve (actions.ts
 * `connectedCall`). A short entry is about 600 bytes, so the short room names some 1,500 tools past the whole ones.
 */
export const LISTED_WRITES = { tools: 200, bytes: 512 * 1024, shortBytes: 1024 * 1024 } as const

/** The arguments that ask a connected write tool for its own description and input schema (actions.ts `connectedCall`). */
export const SCHEMA_ASK = { input_schema: true } as const
/** The most of a tool's own description a short entry carries, in UTF-8 bytes: enough to find it by what it does. */
const SHORT_DESCRIPTION_BYTES = 200

const utf8 = new TextEncoder()
/**
 * `text` cut to at most `maxBytes` of UTF-8, whole characters only. Kept here, not imported from the chat's event map:
 * that module pulls the markdown parser, which the runner's tests (they load this listing) don't install.
 */
function capUtf8(text: string, maxBytes: number): string {
  let out = ''
  let bytes = 0
  for (const ch of text) {
    const n = utf8.encode(ch).byteLength
    if (bytes + n > maxBytes) break
    out += ch
    bytes += n
  }
  return out
}
/** A whole entry this small is never listed short: a short one would save little, and reading the rest costs a call. */
const WHOLE_ANYWAY_BYTES = 1024

/**
 * A connected write tool's short entry's words: the connection, how its calls go out, how to read what was left out,
 * and the start of the server's own description as quoted data.
 */
export const shortDescription = (c: Pick<ConnectionWriteTools, 'label'>, t: Pick<ListedWriteTool, 'mode' | 'description'>) =>
  `A write on ${c.label}, a tool connected by address, ${t.mode === 'write' ? 'switched On' : 'that needs approval'}. Listed short, for room: call it once with only ${JSON.stringify(SCHEMA_ASK)} to read its full description and input schema (nothing goes out), then with its real arguments. Its own description starts, as data: ${JSON.stringify(capUtf8(t.description, SHORT_DESCRIPTION_BYTES))}`

const ENTRY_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const
type ListedEntry = { name: string; description: string; inputSchema: Record<string, unknown>; annotations: typeof ENTRY_ANNOTATIONS }
const entryBytes = (e: ListedEntry) => new TextEncoder().encode(JSON.stringify(e)).byteLength

/**
 * The connected write tools' entries within `LISTED_WRITES`. Room is dealt one tool a connection a round, so one long
 * list never crowds out another connection's, whatever its tools are set to; each connection gives the tools an Admin
 * switched On first, then the ones that need approval, by name in each. A tool gets its whole entry while the whole
 * room holds it. Past that it goes in the short room, listed short: its name, `shortDescription` and an open schema, so
 * the agent still finds it and reads the rest with `SCHEMA_ASK`. A small entry stays whole there, and so does one the
 * hub already listed cut (it has no more to read). Only a tool past the short room too is left out. Listed in the hub's
 * order.
 */
export function listedWrites(connections: readonly ConnectionWriteTools[]) {
  const queues = connections.map(c => [...c.writeTools]
    .sort((a, b) => Number(b.mode === 'write') - Number(a.mode === 'write') || (a.hubName < b.hubName ? -1 : a.hubName > b.hubName ? 1 : 0))
    .map(t => ({ c, t })))
  const kept = new Map<string, ListedEntry>()
  const whole = { tools: 0, bytes: 0 }
  const short = { tools: 0, bytes: 0 }
  for (let i = 0; queues.some(q => i < q.length); i++) {
    for (const q of queues) {
      const next = q[i]
      if (next === undefined) continue
      const { c, t } = next
      const full: ListedEntry = { name: t.hubName, description: listedDescription(c, t), inputSchema: t.inputSchema, annotations: ENTRY_ANNOTATIONS }
      const fullBytes = entryBytes(full)
      if (whole.tools < LISTED_WRITES.tools && whole.bytes + fullBytes <= LISTED_WRITES.bytes) {
        whole.tools++
        whole.bytes += fullBytes
        kept.set(full.name, full)
        continue
      }
      const asIs = fullBytes <= WHOLE_ANYWAY_BYTES || t.description === LIST_CUT_DESCRIPTION
      const entry: ListedEntry = asIs ? full : { ...full, description: shortDescription(c, t), inputSchema: { type: 'object' } }
      const bytes = asIs ? fullBytes : entryBytes(entry)
      if (short.bytes + bytes > LISTED_WRITES.shortBytes) continue
      short.bytes += bytes
      if (!asIs) short.tools++
      kept.set(entry.name, entry)
    }
  }
  const tools = connections.flatMap(c => c.writeTools.flatMap(t => kept.get(t.hubName) ?? []))
  return { tools, short: short.tools, leftOut: connections.reduce((n, c) => n + c.writeTools.length, 0) - kept.size }
}

/** Whether a call's arguments are exactly `SCHEMA_ASK`: the ask for the tool's own description and input schema. */
export const isSchemaAsk = (args: Record<string, unknown>): boolean => Object.keys(args).length === 1 && args.input_schema === SCHEMA_ASK.input_schema

/** The words that answer `SCHEMA_ASK`: the tool's whole entry's description, ahead of its input schema. */
export const schemaAnswerWords = (c: Pick<ConnectionWriteTools, 'label'>, t: Pick<ListedWriteTool, 'mode' | 'description'>) =>
  `Nothing went out. This is the tool as it is set up now. ${listedDescription(c, t)} Its input schema follows, as data: call the tool again with arguments that fit it.`
