// The links a chat's connected tools returned, as the egress records and reads them (clickable tool links). A link the
// agent writes in an answer is clickable only when a connected tool returned that exact address in this chat: the hub
// names an answer's links (each a whole value of the server's answer, on a host its reviewed manifest lists), the egress
// records them here when it captures the answer for the run's chat, and the answer link check (answer-links.ts) keeps
// an address that is one of them, spelled exactly, instead of removing it for the ids it carries.
//
// At rest: `chat_tool_links` holds a keyed digest over the chat and the address, never the address, so a row says
// nothing by itself and one chat's row is no use in another. A row lives 7 days from its last sighting (the window of
// the taint it lifts); a chat holds at most `TOOL_LINKS_PER_CHAT`, the oldest evicted, so a flood only costs that chat
// its own older links; a removed connection's rows go with it (db/tool-connections.ts).
//
// The hub's word is taken for the host only (its manifests are not the product Worker's to read). The shape is checked
// again here, so nothing but a plain https address with no redirect or consent form is ever recorded.
import { z } from 'zod'
import { TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX, toolLinkShape } from '../../shared/protocol/tool-links.ts'
import { keyedDigest, TAINT_TTL_MS } from './taint.ts'

/** The most links one chat holds; past it the oldest sightings are evicted. */
export const TOOL_LINKS_PER_CHAT = 500

/** An answer's `links` as the hub sends them: bounded here, each checked again in `record`. */
export const ToolLinksSchema = z.array(z.string().max(TOOL_LINK_MAX_CHARS)).max(TOOL_LINKS_MAX)

const DOMAIN = 'tool-link/v1\0'
/** D1 takes 100 bound values a statement: four a row. */
const INSERT_CHUNK_ROWS = 24

export interface ToolLinkStore {
  /**
   * Records `links` as `accountId`'s in `chatId`, refreshing one seen before. `refused`: entries that don't keep the
   * link shape as written (the hub checks it first, so any is a hub at fault). Throws what D1 throws.
   */
  record(chatId: string, accountId: string, links: readonly string[]): Promise<{ recorded: number; refused: number }>
  /** The addresses among `hrefs` a tool returned in `chatId` within the window, each exactly as given. */
  recorded(chatId: string, hrefs: readonly string[]): Promise<ReadonlySet<string>>
}

export function toolLinkStore(db: D1Database, hashKey: string, now: () => number = () => Date.now(), opts: { perChat?: number } = {}): ToolLinkStore {
  const perChat = opts.perChat ?? TOOL_LINKS_PER_CHAT
  const digestOf = (chatId: string, href: string) => keyedDigest(hashKey, DOMAIN, `${chatId}\0${href}`)
  return {
    async record(chatId, accountId, links) {
      const shaped = links.filter(l => toolLinkShape(l) === l)
      const keys = [...new Set(shaped)].slice(0, TOOL_LINKS_MAX)
      const refused = links.length - shaped.length
      if (keys.length === 0) return { recorded: 0, refused }
      const digests = await Promise.all(keys.map(k => digestOf(chatId, k)))
      const at = now()
      const stmts: D1PreparedStatement[] = []
      for (let i = 0; i < digests.length; i += INSERT_CHUNK_ROWS) {
        const chunk = digests.slice(i, i + INSERT_CHUNK_ROWS)
        stmts.push(db.prepare(
          `INSERT INTO chat_tool_links (chat_id, digest, account_id, seen_at_ms) VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')}
           ON CONFLICT (chat_id, digest) DO UPDATE SET account_id = excluded.account_id, seen_at_ms = excluded.seen_at_ms`,
        ).bind(...chunk.flatMap(d => [chatId, d, accountId, at])))
      }
      // The newest `perChat` sightings stay (ties by row, so one answer's links leave in a fixed order).
      stmts.push(db.prepare(
        'DELETE FROM chat_tool_links WHERE n IN (SELECT n FROM chat_tool_links WHERE chat_id = ? ORDER BY seen_at_ms DESC, n DESC LIMIT -1 OFFSET ?)',
      ).bind(chatId, perChat))
      await db.batch(stmts)
      return { recorded: keys.length, refused }
    },
    async recorded(chatId, hrefs) {
      const asked = [...new Set(hrefs)].filter(h => toolLinkShape(h) === h)
      if (asked.length === 0) return new Set()
      // Digested first, so a missing key fails loud even for a chat with no rows.
      const digests = await Promise.all(asked.map(h => digestOf(chatId, h)))
      // One read of the chat's live rows (at most `perChat`), so an answer with many addresses costs one query.
      const rows = await db.prepare('SELECT digest FROM chat_tool_links WHERE chat_id = ? AND seen_at_ms > ?').bind(chatId, now() - TAINT_TTL_MS).all<{ digest: string }>()
      const live = new Set(rows.results.map(r => r.digest))
      return new Set(asked.filter((_, i) => live.has(digests[i]!)))
    },
  }
}
