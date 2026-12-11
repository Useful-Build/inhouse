// A connected tool's call in plain words, for Activity only: the approval card keeps its exact words ("Use
// gorgias_add_internal_note in Gorgias"), since it must show exactly what goes out. Made from the tool's own name and the
// connection's name (our words), never from the server's description (N44). One function for the product Worker
// (server/outbox/card.ts) and the demo (src/agent/mock-actions.ts), so the demo can only show what the product sends.

/** Leading words that say a call only reads. A server's own `readOnlyHint` would have classed the tool `read`, so a call that reaches the write path never carries one: its name is all there is. */
const READ_VERBS: ReadonlySet<string> = new Set([
  'get', 'list', 'search', 'find', 'fetch', 'read', 'retrieve', 'query', 'lookup', 'look', 'describe', 'view', 'show', 'whoami', 'me', 'count',
])

/** A tool name's words, lower case: split on `_`, `.`, `-` and camelCase ("addInternalNote", "add_internal_note"). */
export function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_.-]+/).filter(w => w !== '').map(w => w.toLowerCase())
}

export interface PlainToolCall {
  /** "Add internal note in Gorgias"; "Use Gorgias" when the name says nothing past the tool's own name. */
  title: string
  /** Its name says it only reads ("list_customers", "whoami"). Only a hint: the name is the server's, so Activity hides such a call only while nothing came of it. */
  reads: boolean
}

/**
 * `tool`: the server's tool name or ours (`<slug>_<tool>`). `connection`: its slug (`mcp:<slug>`'s) and the name it shows.
 * Leading words that only repeat the connection ("gorgias_", "linear_") are dropped, so the line names it once.
 */
export function plainToolCall(tool: string, connection: { slug: string; label: string }): PlainToolCall {
  const own = new Set([connection.slug.toLowerCase(), ...nameWords(connection.label)])
  const words = nameWords(tool)
  while (words.length > 1 && own.has(words[0]!)) words.shift()
  const reads = READ_VERBS.has(words[0] ?? '')
  if (words.length === 0 || (words.length === 1 && own.has(words[0]!))) return { title: `Use ${connection.label}`, reads }
  const phrase = words.join(' ')
  return { title: `${phrase[0]!.toUpperCase()}${phrase.slice(1)} in ${connection.label}`, reads }
}
