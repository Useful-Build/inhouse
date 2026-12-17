// The thread's row keys. A question keeps the key it was first shown under (the store's `rowKeyOf`, past the
// `local-…` rename), and an answer turn is keyed by the question before it and how many turns came since, so the turn the
// person waits for has its row from Send and keeps it (and its DOM node) when its first part arrives.
// A turn keeps the key it was first shown under, too: a page can start part way into a turn (an odd count, or a turn of
// several parts), with no question above it yet, and when the earlier page lands with its question and first parts, a
// new key would draw the row again. Message Scroller holds the reader's place on its first row, so a row drawn again there
// throws the view up into the new page (and, near the top again, reads the next page with no scroll). `kept` holds each
// turn's key by its messages' ids, for one chat, and outlives the thread on screen (ui/agent/view-memory.ts).
import { turnKey } from './bubbles'

/** A thread block as the keys see it: a question, a turn's agent messages (oldest first), or an event row. */
export type KeyedBlock = { kind: 'user'; key: string } | { kind: 'turn'; ids: readonly string[] } | { kind: 'event'; id: string }

/**
 * Each block's row key, and a last one for the turn the person waits for before its first part (`waiting`). A turn with
 * no question above it is keyed by its first message as first shown, so two such turns (each the top of a page) never
 * share a key.
 */
export function threadRowKeys(blocks: readonly KeyedBlock[], waiting: boolean, kept: Map<string, string>): string[] {
  const keys: string[] = []
  let q: string | null = null
  let n = 0
  for (const b of blocks) {
    if (b.kind === 'user') { q = b.key; n = 0; keys.push(q); continue }
    if (b.kind === 'event') { keys.push(b.id); continue }
    const was = b.ids.map(id => kept.get(id)).find(k => k !== undefined)
    const key = was ?? (q === null ? `turn:top:${b.ids[0]}` : turnKey(q, n))
    n++
    for (const id of b.ids) kept.set(id, key)
    keys.push(key)
  }
  if (waiting && blocks.at(-1)?.kind !== 'turn') keys.push(turnKey(q, n))
  return keys
}
