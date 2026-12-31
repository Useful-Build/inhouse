// The history tools' reads: a member's own past chats, searched through the FTS5 indexes over
// chat_messages (0141) and questions (0953) and read in full. One visibility rule with memory (../memory/visibility.ts): the member's own
// chats that aren't deleted. User and agent messages only; event rows aren't conversation. A `user` row the server wrote
// (a job's continuation, an action's or a question's resume, `extra_json.source`) isn't the person's either:
// left out, so the agent never reads its own carry-on notes back as something the person said.
// Every routine run's chat is the routine principal's, so for a run the owner alone doesn't say whose it is: it also
// reads only the runs the person it acts for may read (routines/run-access.ts).
// A question and its answer live in `questions`, not in the message's text: they are read from there, and only by
// whoever the card was asked of (questions/types.ts `askedOfViewer`), so an answer never leaves its person.
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { all, first, stmt } from '../../../db/sql.ts'
import { answersOf, stepsOf } from '../../../questions/types.ts'
import type { QuestionRow } from '../../../questions/types.ts'
import { actingMemberFor } from '../../../routines/acting.ts'
import { READABLE_RUN_CHATS } from '../../../routines/run-access.ts'
import { chatVisible, matchExpression } from '../memory/visibility.ts'

export interface HistoryHit {
  chatId: string
  chatTitle: string
  messageId: string
  role: 'user' | 'agent'
  /** The matching words in context, matches marked `**like this**`. */
  snippet: string
  atMs: number
}

export interface HistoryMessage {
  pos: number
  role: 'user' | 'agent'
  text: string
  atMs: number
  /** What the person quoted with this message: an answer they replied to, or what a Slack thread said before they asked. */
  quote: string | null
  /** The names of the files they attached to it. */
  attachments: string[]
  /** What the agent asked on a question card at this point, each with what the person answered. */
  questions: AskedQuestion[]
}

export interface AskedQuestion {
  question: string
  /** Null while the card waits (`open`), and for one that expired or was withdrawn. */
  answer: string | null
  open: boolean
}

export interface HistoryChat {
  id: string
  title: string
  createdAtMs: number
  lastAtMs: number
  messages: HistoryMessage[]
  /** The position to read on from, or null on the last page. */
  nextPos: number | null
}

export interface HistoryStore {
  search(memberId: string, query: string, opts: { afterMs: number | null; beforeMs: number | null; limit: number }): Promise<HistoryHit[]>
  /** A visible chat's messages in order from `fromPos`, or null when the chat isn't the member's (or is deleted). */
  read(memberId: string, chatId: string, opts: { fromPos: number; limit: number }): Promise<HistoryChat | null>
}

/** Not a `user` row the server wrote: one whose `extra_json` names a `source`. */
const personOrAgent = (t: string): string =>
  `NOT (${t}.role = 'user' AND ${t}.extra_json IS NOT NULL AND json_extract(${t}.extra_json, '$.source') IS NOT NULL)`

/** The `questions` row aliased `q` was asked of the person: two parameters, their member id twice. */
const ASKED_OF_PERSON = `(q.asked_of = ? OR (q.asked_of = 'admins' AND EXISTS (SELECT 1 FROM members WHERE id = ? AND role = 'admin' AND status = 'active')))`

type CardWords = Pick<QuestionRow, 'question' | 'options_json' | 'steps_json' | 'answer' | 'answers_json'>

/** Marks a match inside a column's whole text: control characters, which no one types. */
const OPEN = '\u0002'
const CLOSE = '\u0003'

/**
 * A highlighted column of `questions_words` cut back into the card's parts, by the parts' own lengths (a part may hold
 * line breaks itself): the view joins them with one line break.
 */
function partsOf(marked: string, parts: string[]): string[] {
  let at = 0
  return parts.map(part => {
    const from = at
    for (let left = part.length; left > 0; at++) if (marked[at] !== OPEN && marked[at] !== CLOSE) left--
    while (marked[at] === CLOSE) at++
    const cut = marked.slice(from, at)
    at++
    return cut
  })
}

/** At most 160 characters of a part, around its first match, with the match marked `**like this**`. */
function clipped(marked: string): string {
  const chars = [...marked]
  const from = Math.max(0, chars.indexOf(OPEN) - 60)
  let cut = chars.slice(from, from + 160).join('')
  if (cut.lastIndexOf(OPEN) > cut.lastIndexOf(CLOSE)) cut += CLOSE
  return JSON.stringify(`${from > 0 ? '…' : ''}${cut.replaceAll(OPEN, '**').replaceAll(CLOSE, '**')}${from + 160 < chars.length ? '…' : ''}`)
}

/** The first two questions of a card that matched, each beside its own answer, and how many more did. */
function cardSnippet(card: CardWords, asked: string, answered: string | null): string {
  const questions = partsOf(asked, stepsOf(card).map(s => s.question))
  const given = answersOf(card)
  const answers = given === null || answered === null ? null : partsOf(answered, given)
  const pairs = questions.flatMap((q, i) => {
    const a = answers?.[i]
    if (!q.includes(OPEN) && !a?.includes(OPEN)) return []
    return [`${clipped(q)} ${a === undefined ? 'Never answered.' : `The person answered: ${clipped(a)}`}`]
  })
  // A loose query matches most of a card: the rest is read with the chat.
  const more = pairs.length > 2 ? `; and ${pairs.length - 2} more` : ''
  return `Question card: ${pairs.slice(0, 2).join('; ')}${more}`
}

/**
 * On the `chats` row aliased `ch`, with one `?` (the chat the reader is in): a task that read a customer's details
 * (db/customer-reads.ts) is read from itself only. What it holds stays in the chat that asked, so no other task carries
 * a name or an email on to where nothing marks it.
 */
const KEPT_APART = '(ch.id IS ? OR NOT EXISTS (SELECT 1 FROM customer_data_reads WHERE chat_id = ch.id))'

/**
 * `chatId`: the chat the reader is in, which names the person a routine run acts for. A run that acts for no one, or a
 * routine principal's read without it, reads only the runs the whole team may read.
 */
export function historyStore({ db, chatId: readerChatId }: { db: D1Database; chatId?: string }): HistoryStore {
  /**
   * The chats `memberId` may read, on the `chats` row aliased `ch`: the condition and its parameters. `person`: whose
   * question cards they are (a run's acting member, or null for no one).
   */
  const visible = async (memberId: string): Promise<{ sql: string; params: (string | null)[]; person: string | null }> => {
    const here = readerChatId ?? null
    if (memberId !== SYSTEM_MEMBER_ID) return { sql: `${chatVisible('ch')} AND ${KEPT_APART}`, params: [memberId, here], person: memberId }
    const acting = readerChatId === undefined ? null : await actingMemberFor(db, { ownerId: memberId, chatId: readerChatId })
    return { sql: `${chatVisible('ch')} AND ch.id IN ${READABLE_RUN_CHATS} AND ${KEPT_APART}`, params: [memberId, acting, here], person: acting }
  }
  return {
    async search(memberId, query, { afterMs, beforeMs, limit }) {
      const match = matchExpression(query)
      if (match === null) return []
      const chats = await visible(memberId)
      const said = await all<HistoryHit>(db, stmt(
        `SELECT cm.chat_id AS chatId, COALESCE(ch.custom_title, ch.title) AS chatTitle, cm.id AS messageId, cm.role AS role,
           snippet(chat_messages_fts, 0, '**', '**', '…', 16) AS snippet, cm.at_ms AS atMs
         FROM chat_messages_fts f JOIN chat_messages cm ON cm.n = f.rowid JOIN chats ch ON ch.id = cm.chat_id
         WHERE chat_messages_fts MATCH ? AND ${chats.sql} AND cm.role IN ('user', 'agent') AND ${personOrAgent('cm')}
           AND (? IS NULL OR cm.at_ms >= ?) AND (? IS NULL OR cm.at_ms < ?)
         ORDER BY bm25(chat_messages_fts), cm.n DESC LIMIT ?`,
        match, ...chats.params, afterMs, afterMs, beforeMs, beforeMs, limit,
      ))
      const cards = await all<Omit<HistoryHit, 'role' | 'snippet'> & CardWords & { asked: string; answered: string | null }>(db, stmt(
        `SELECT q.chat_id AS chatId, COALESCE(ch.custom_title, ch.title) AS chatTitle, q.turn_id || '.q' AS messageId,
           q.question, q.options_json, q.steps_json, q.answer, q.answers_json,
           highlight(questions_fts, 0, char(2), char(3)) AS asked, highlight(questions_fts, 1, char(2), char(3)) AS answered,
           COALESCE(q.answered_at_ms, q.created_at_ms) AS atMs
         FROM questions_fts f JOIN questions q ON q.rowid = f.rowid JOIN chats ch ON ch.id = q.chat_id
         WHERE questions_fts MATCH ? AND ${chats.sql} AND ${ASKED_OF_PERSON} AND q.state <> 'open'
           AND (? IS NULL OR COALESCE(q.answered_at_ms, q.created_at_ms) >= ?) AND (? IS NULL OR COALESCE(q.answered_at_ms, q.created_at_ms) < ?)
         ORDER BY bm25(questions_fts), q.created_at_ms DESC LIMIT ?`,
        match, ...chats.params, chats.person, chats.person, afterMs, afterMs, beforeMs, beforeMs, limit,
      ))
      const asked = cards.map((c): HistoryHit => ({
        chatId: c.chatId, chatTitle: c.chatTitle, messageId: c.messageId, role: 'agent', snippet: cardSnippet(c, c.asked, c.answered), atMs: c.atMs,
      }))
      // The two indexes' scores don't compare (a handful of cards beside every message), so the lists take turns, and
      // neither crowds the other out.
      return Array.from({ length: Math.max(asked.length, said.length) }, (_, i) => [said[i], asked[i]]).flat()
        .filter((h): h is HistoryHit => h !== undefined).slice(0, limit)
    },

    async read(memberId, chatId, { fromPos, limit }) {
      const chats = await visible(memberId)
      const chat = await first<{ id: string; title: string; createdAtMs: number; lastAtMs: number }>(db, stmt(
        `SELECT ch.id AS id, COALESCE(ch.custom_title, ch.title) AS title, ch.created_at_ms AS createdAtMs, ch.last_at_ms AS lastAtMs
         FROM chats ch WHERE ch.id = ? AND ${chats.sql}`,
        chatId, ...chats.params,
      ))
      if (!chat) return null
      const asked = await all<CardWords & { id: string; turn_id: string; state: QuestionRow['state'] }>(db, stmt(
        `SELECT q.id, q.turn_id, q.question, q.options_json, q.steps_json, q.answer, q.answers_json, q.state
         FROM questions q WHERE q.chat_id = ? AND ${ASKED_OF_PERSON} ORDER BY q.created_at_ms, q.id`,
        chatId, chats.person, chats.person,
      ))
      // Each card sits at its own message, or, stored without one (its turn had ended), after its turn's last message.
      const places = asked.length === 0 ? [] : await all<{ turnId: string; questionId: string | null; pos: number }>(db, stmt(
        `SELECT turn_id AS turnId, json_extract(part_json, '$.questionId') AS questionId, MAX(pos) AS pos FROM chat_messages
         WHERE chat_id = ? AND role <> 'event' GROUP BY turnId, questionId`,
        chatId,
      ))
      const cards = asked.map(c => {
        const turn = places.filter(p => p.turnId === c.turn_id)
        // A card of a turn with no stored message has no place to show.
        const pos = turn.find(p => p.questionId === c.id)?.pos ?? (turn.length === 0 ? null : Math.max(...turn.map(p => p.pos)))
        return { ...c, pos }
      })
      // An agent's row without text is a card, a table or the like: nothing to read, unless a question sits there.
      const spoken = `(role IN ('user', 'agent') AND ${personOrAgent('chat_messages')} AND (role = 'user' OR text <> ''))`
      const rows = await all<Pick<HistoryMessage, 'pos' | 'role' | 'text' | 'atMs'> & { extra: string | null; spoken: 0 | 1 }>(db, stmt(
        `SELECT pos, role, text, at_ms AS atMs, extra_json AS extra, ${spoken} AS spoken FROM chat_messages
         WHERE chat_id = ? AND pos >= ? AND (${spoken} OR pos IN (SELECT value FROM json_each(?))) ORDER BY pos LIMIT ?`,
        chatId, fromPos, JSON.stringify(cards.map(c => c.pos)), limit + 1,
      ))
      const messages = rows.slice(0, limit).map(({ extra, spoken, role, text, ...m }): HistoryMessage => {
        const questions = cards.filter(c => c.pos === m.pos).flatMap(c => {
          const answers = answersOf(c)
          return stepsOf(c).map((s, i): AskedQuestion => ({ question: s.question, answer: answers === null ? null : answers[i]!, open: c.state === 'open' }))
        })
        // A server-written row that only holds the card's place: none of its words are read.
        if (!spoken) return { ...m, role: 'agent', text: '', quote: null, attachments: [], questions }
        // As do/brand-agent/projection.ts writes it (an agent row's holds neither).
        const sent = (extra === null ? {} : JSON.parse(extra)) as { quote?: string; attachments?: { name: string }[] }
        return { ...m, role, text, quote: sent.quote ?? null, attachments: (sent.attachments ?? []).map(a => a.name), questions }
      })
      return { ...chat, messages, nextPos: rows.length > limit ? rows[limit].pos : null }
    },
  }
}
