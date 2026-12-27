// The history tools (agent-tools "5. History"): search and read the run's person's own past
// chats. A routine's run reads past runs instead: those the person it acts for may read (store.ts).
import { z } from 'zod'
import { ChatIdSchema } from '../../../../shared/contract/chat-ids.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolDeps, ToolHandler, ToolScope } from '../../server/tool.ts'
import { historyStore } from './store.ts'
import type { HistoryMessage } from './store.ts'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const dayMs = (d: string) => {
  const ms = Date.parse(`${d}T00:00:00.000Z`)
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== d ? null : ms
}
/** The most of one message's text in one answer, so a page stays readable. */
const MAX_TEXT = 4000
/**
 * `from_position` carries a place inside a message too: its position plus this times the characters already read. So
 * whoever reads on passes back one number they were given, as with `next_position`. A stored message is at most 2 MB, so
 * the number stays a safe integer.
 */
const INSIDE = 1_000_000_000

/** A message's text from `start`, at most `MAX_TEXT` of it, and where to read on from (null at its end). */
function partOf(m: HistoryMessage, start: number): { text: string; readOnFrom: number | null } {
  if (m.text.length - start <= MAX_TEXT) return { text: m.text.slice(start), readOnFrom: null }
  // Half of a character (a cut emoji) is lost on the wire: the next part starts with the whole one.
  const text = m.text.slice(start, start + MAX_TEXT).replace(/[\uD800-\uDBFF]$/, '')
  return { text, readOnFrom: m.pos + (start + text.length) * INSIDE }
}
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const who = (role: 'user' | 'agent') => (role === 'user' ? 'Person' : 'Agent')
/**
 * What came with a person's message, on lines of its own. As JSON strings, so nothing quoted (a line break, a quote
 * mark) can end the quote and read as the person's or the agent's words. A send holds its quote to 4,000 characters.
 */
const sentWith = (m: HistoryMessage) =>
  `${m.quote === null ? '' : `\n[Quoted with this message: ${JSON.stringify(m.quote)}]`}${m.attachments.length === 0 ? '' : `\n[Files attached: ${m.attachments.map(n => JSON.stringify(n)).join(', ')}]`}`

/** A card's questions and answers, as JSON strings for the same reason. An answer shows once the whole message has. */
const askedWith = (m: HistoryMessage) => m.questions.map(q =>
  `Agent asked (${day(m.atMs)}): ${JSON.stringify(q.question)}\n${q.answer !== null ? `The person answered: ${JSON.stringify(q.answer)}` : q.open ? 'Not answered yet.' : 'Never answered.'}`).join('\n')

const storeOf = (deps: ToolDeps, scope: ToolScope) => historyStore({ db: deps.db, chatId: scope.chatId })

/** The history area's handlers (composed in ../index.ts). */
export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  history_search: tool({
    input: z.object({
      query: z.string().min(1).max(200).describe('Keywords, or "an exact phrase" in double quotes. Any of the words can match; best matches first.'),
      after: z.string().regex(DAY).optional().describe('Only messages on or after this day, "YYYY-MM-DD" (UTC).'),
      before: z.string().regex(DAY).optional().describe('Only messages before this day, "YYYY-MM-DD" (UTC).'),
      limit: z.number().int().min(1).max(20).default(10).describe('At most this many matches (1 to 20).'),
    }).strict(),
    async call({ query, after, before, limit }, scope, deps) {
      const afterMs = after === undefined ? null : dayMs(after)
      const beforeMs = before === undefined ? null : dayMs(before)
      if (afterMs === null && after !== undefined) return refusal('invalid_date', `"${after}" isn't a day. Write it as YYYY-MM-DD, like "2026-11-03".`)
      if (beforeMs === null && before !== undefined) return refusal('invalid_date', `"${before}" isn't a day. Write it as YYYY-MM-DD, like "2026-11-03".`)
      const hits = await storeOf(deps, scope).search(scope.memberId, query, { afterMs, beforeMs, limit })
      if (hits.length === 0) return answer(`No past chat matches "${query}". Try other words or a wider date range.`, { matches: [] })
      const lines = hits.map(h => `- ${day(h.atMs)}, "${h.chatTitle}" (chat_id: ${h.chatId}), ${who(h.role)}: ${h.snippet}`)
      return answer(`${hits.length} ${hits.length === 1 ? 'match' : 'matches'}. Read a chat in full with history_read:\n${lines.join('\n')}`, {
        matches: hits.map(h => ({ chat_id: h.chatId, chat_title: h.chatTitle, role: h.role, snippet: h.snippet, at: new Date(h.atMs).toISOString() })),
      })
    },
  }),

  history_read: tool({
    input: z.object({
      chat_id: ChatIdSchema.describe('The `chat_id` that history_search returned.'),
      from_position: z.number().int().min(0).default(0).describe('Read on from this position (the previous page\'s `next_position`, or the `read_on_from` of a message that was cut).'),
      limit: z.number().int().min(1).max(50).default(20).describe('At most this many messages (1 to 50).'),
    }).strict(),
    async call({ chat_id, from_position, limit }, scope, deps) {
      const fromPos = from_position % INSIDE
      const start = Math.floor(from_position / INSIDE)
      const chat = await storeOf(deps, scope).read(scope.memberId, chat_id, { fromPos, limit })
      if (!chat) return refusal('not_found', `No past chat of this person has chat_id "${chat_id}". Use history_search to find it.`)
      const parts = chat.messages.map(m => ({ m, ...partOf(m, m.pos === fromPos ? start : 0) }))
      const lines = parts.map(({ m, text, readOnFrom }) => {
        // A row that only holds a card has nothing of its own to say.
        const said = m.text === '' && m.questions.length > 0 ? ''
          : `${who(m.role)} (${day(m.atMs)}): ${text}${readOnFrom === null ? '' : `… (cut: read on with from_position ${readOnFrom})`}${sentWith(m)}`
        return [said, readOnFrom === null ? askedWith(m) : ''].filter(Boolean).join('\n')
      })
      const head = `"${chat.title}", started ${day(chat.createdAtMs)}, last ${day(chat.lastAtMs)}.`
      const body = lines.length === 0 ? 'No messages from that position.' : lines.join('\n\n')
      const more = chat.nextPos === null ? '' : `\n\nMore: call history_read with from_position ${chat.nextPos}.`
      return answer(`${head}\n\n${body}${more}`, {
        chat_id: chat.id,
        title: chat.title,
        messages: parts.map(({ m, text, readOnFrom }) => ({
          position: m.pos, role: m.role, text, ...(readOnFrom === null ? {} : { read_on_from: readOnFrom }), at: new Date(m.atMs).toISOString(),
          ...(m.quote === null ? {} : { quote: m.quote }), ...(m.attachments.length === 0 ? {} : { attachments: m.attachments }),
          ...(m.questions.length === 0 || readOnFrom !== null ? {} : { questions: m.questions.map(q => ({ question: q.question, answer: q.answer })) }),
        })),
        next_position: chat.nextPos,
      })
    },
  }),
}
