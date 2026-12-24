// Chats: routes 22 to 28, 49 and 177.
//
// A chat is its owner's: a member (a person, or the smoke check on its own chat) reads and changes only their
// own, and another person's chat answers 404 before `requireObject` (a caught refusal would be a 403); a list filters
// by owner, then `requireObject({ ownerId: self })`. An Admin is no exception, and nobody reads every chat (one door).
// Whether a chat is `running`, and the runs a reload attaches to, come from the BrandAgent (`chatRuns`).
import { z } from 'zod'
import { ChatIdsInputSchema, ChatPinInputSchema, ChatRenameInputSchema } from '../../shared/contract/chats.ts'
import type { ChatPageCards, ChatSummary, StoredMessage } from '../../shared/contract/chats.ts'
import type { TurnFile } from '../../shared/contract/runs.ts'
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import { CursorSchema } from '../../shared/contract/paging.ts'
import { CreateChatInputSchema } from '../../shared/contract/requests.ts'
import type { Handler, HandlerContext } from '../routes.ts'
import { apiError, apiJson } from '../http.ts'
import { decodeCursor, encodeCursor, readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ChatKey, ChatRecord } from '../db/chats.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { actorOf } from './runs.ts'
import { settledQuestion } from '../questions/flow.ts'
import { toQuestion } from '../questions/types.ts'

/** A chat's history comes 50 messages a page (as the demo engine pages it). */
export const HISTORY_PAGE = 50

/** The most chats the BrandAgent is asked about at once: its storage binds 100 values a statement. */
const RUN_IDS = 100

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: CursorSchema.optional(),
  deleted: z.enum(['true', 'false']).optional(),
}).strict()
const HistoryQuerySchema = z.object({ cursor: CursorSchema.optional() }).strict()

/** Who reads: a member (an Admin included) or the smoke member reads their own chats; nobody else. */
function reader(c: HandlerContext): { ownerId: string } | null {
  const by = actorOf(c.principal)
  return by ? { ownerId: by.memberId } : null
}

/**
 * The chats among `ids` with a live run in the BrandAgent. A deleted chat whose running turn is in its stop grace still
 * reads `running: true`: it means a turn is still ending.
 */
async function runningOf(c: HandlerContext, ids: string[]): Promise<Set<string>> {
  const groups = Array.from({ length: Math.ceil(ids.length / RUN_IDS) }, (_, i) => ids.slice(i * RUN_IDS, (i + 1) * RUN_IDS))
  const runs = (await Promise.all(groups.map(g => brandAgent(c.env).chatRuns(g)))).flat()
  return new Set(runs.filter(r => r.live).map(r => r.chatId))
}

const summary = (r: ChatRecord, running: Set<string>): ChatSummary =>
  ({ id: r.id, title: r.title, customTitle: r.customTitle, pinned: r.pinned, deleted: r.deleted, at: r.at, rev: r.rev, running: running.has(r.id), openedAt: r.openedAt })

const summaries = async (c: HandlerContext, rs: ChatRecord[]) => {
  const running = await runningOf(c, rs.map(r => r.id))
  return rs.map(r => summary(r, running))
}

/** `<ms>:<id>`, the list's keyset. */
function chatKey(cursor: string | undefined): ChatKey | null | undefined {
  if (cursor === undefined) return null
  const key = decodeCursor(cursor)
  const m = key === null ? null : /^(\d+):(.+)$/.exec(key)
  return m && ChatIdSchema.safeParse(m[2]).success ? { atMs: Number(m[1]), id: m[2] } : undefined
}

/** Route 22, `GET /api/chats?cursor&limit&deleted`: newest first, `(last_at_ms DESC, id DESC)`; the first live page brings the older pinned ones too (`pinned`). */
export const listChats: Handler = async c => {
  const who = reader(c)
  if (!who) return apiError('forbidden')
  const q = readQuery(c.request, ListQuerySchema)
  if ('error' in q) return q.error
  const after = chatKey(q.ok.cursor)
  if (after === undefined) return apiError('invalid')
  const { chats } = storesOf(c)
  const deleted = q.ok.deleted === 'true'
  const [rows, pins] = await Promise.all([
    chats.list({ ownerId: who.ownerId, deleted, limit: q.ok.limit + 1, after }),
    after === null && !deleted ? chats.pinned(who.ownerId) : null,
  ])
  c.access.requireObject({ ownerId: who.ownerId })
  const page = rows.slice(0, q.ok.limit)
  const last = page.at(-1)
  const onPage = new Set(page.map(r => r.id))
  const older = pins?.filter(r => !onPage.has(r.id))
  const items = await summaries(c, [...page, ...(older ?? [])])
  return apiJson({
    items: items.slice(0, page.length), nextCursor: rows.length > q.ok.limit && last ? encodeCursor(`${last.at.ms}:${last.id}`) : null,
    ...(older ? { pinned: items.slice(page.length) } : {}),
  })
}

/** Route 23, `POST /api/chats` `{ id, title }`: idempotent for its owner (the chat as saved); another person's id is 404. */
export const createChat: Handler = async c => {
  const by = actorOf(c.principal)
  if (!by) return apiError('forbidden')
  const body = await readBody(c.request, CreateChatInputSchema)
  if ('error' in body) return body.error
  const saved = await storesOf(c).chats.create(body.ok, writer(c))
  if (saved.ownerId !== by.memberId) return apiError('not_found')
  c.access.requireObject({ ownerId: saved.ownerId })
  return apiJson((await summaries(c, [saved]))[0])
}

/**
 * Route 24, `GET /api/chats/:id?cursor`: the chat, a page of its history (`pos DESC`) and the runs a reload attaches
 * to: the live run and every ended run whose turns aren't all in D1 yet. Each stored answer carries its turn's steps
 * summary (`steps`), so its steps row is final in the first frame without reading the trace.
 */
export const getChat: Handler = async c => {
  const who = reader(c)
  if (!who) return apiError('forbidden')
  const chatId = ChatIdSchema.safeParse(c.params.id)
  if (!chatId.success) return apiError('not_found')
  const before = historyCursor(c)
  if (typeof before === 'object' && before !== null) return before.error
  // The runs before the history: a turn whose flush lands between the two reads is then in one or both (the client keys
  // messages by id, so both is fine; read the other way round, it could be in neither). The steps summaries come in the
  // same call, since the page's ids aren't known before it is read. Then the page, in one D1 batch. A chat that isn't
  // the caller's throws the BrandAgent's answer away (its steps are the caller's own only) and reads nothing of the chat.
  const open = await brandAgent(c.env).chatOpen(chatId.data, { owner: who.ownerId }, before, HISTORY_PAGE)
  const page = await historyPage(storesOf(c), chatId.data, who.ownerId, before)
  if (!page) return apiError('not_found')
  c.access.requireObject({ ownerId: page.chat.ownerId })
  const messages = page.messages.map(m => (m.role === 'agent' && Object.hasOwn(open.steps, m.trace) ? { ...m, steps: open.steps[m.trace] } : m))
  const cards = await pageCards(c, page.messages)
  return apiJson({ ...page, chat: summary(page.chat, new Set(open.runs.filter(r => r.live).map(r => r.chatId))), messages, runs: open.runs, ...(cards ? { cards } : {}) })
}

/**
 * The cards a page's messages ask for, as the caller sees them (`ChatPageCardsSchema`), read in parallel: an action they
 * may not see and a question still open are left out, as their own routes (121, 140 `?settled=`) leave them. None for a
 * caller who isn't a brand person (no card route answers one).
 */
async function pageCards(c: HandlerContext, messages: readonly StoredMessage[]): Promise<ChatPageCards | null> {
  const p = c.principal
  if (p.kind !== 'person') return null
  const asks = new Set<string>()
  const questions = new Set<string>()
  for (const m of messages) {
    if (m.role !== 'agent') continue
    if (m.part.type === 'ask' && m.part.actionId !== '') asks.add(m.part.actionId)
    else if (m.part.type === 'question' && m.part.questionId !== '') questions.add(m.part.questionId)
  }
  const viewer = { memberId: p.memberId, role: p.role }
  const stores = storesOf(c)
  const [rows, settled] = await Promise.all([
    Promise.all([...asks].map(id => stores.outbox.get(viewer, id))),
    Promise.all([...questions].map(id => settledQuestion(stores.questions, viewer, id))),
  ])
  const seen = rows.filter(r => r !== null)
  return {
    actions: seen.length === 0 ? [] : await stores.outbox.cards(viewer, seen, c.nowMs),
    settledQuestions: settled.filter(q => q !== null).map(toQuestion),
  }
}

/** A history page's `cursor` (`p<pos>`): the position it reads before, null for the newest page, or the 400 answer. */
export function historyCursor(c: HandlerContext): number | null | { error: Response } {
  const q = readQuery(c.request, HistoryQuerySchema)
  if ('error' in q) return { error: q.error }
  if (q.ok.cursor === undefined) return null
  const m = /^p(\d+)$/.exec(decodeCursor(q.ok.cursor) ?? '')
  return m ? Number(m[1]) : { error: apiError('invalid') }
}

/**
 * A page of `ownerId`'s chat's history (`pos DESC`), the files its turns saved and the question cards owed to them, with
 * the chat: one D1 batch (db/chats.ts `page`). Null when the chat isn't there or isn't `ownerId`'s.
 */
export async function historyPage(stores: ReturnType<typeof storesOf>, chatId: string, ownerId: string, before: number | null): Promise<{ chat: ChatRecord; messages: StoredMessage[]; files: TurnFile[]; nextCursor: string | null; slack: string | null | undefined } | null> {
  const page = await stores.chats.page(chatId, ownerId, before, HISTORY_PAGE)
  if (!page) return null
  return { chat: page.chat, messages: page.messages, files: page.files, nextCursor: page.next === null ? null : encodeCursor(`p${page.next}`), slack: page.slack }
}

/** The owner's own chat for a write (25, 26, 177), or the 404 answer; `requireObject` passed. */
async function ownChat(c: HandlerContext): Promise<{ chatId: string; ownerId: string } | { error: Response }> {
  const by = actorOf(c.principal)
  if (!by) return { error: apiError('forbidden') }
  const chatId = ChatIdSchema.safeParse(c.params.id)
  if (!chatId.success) return { error: apiError('not_found') }
  const owner = await storesOf(c).chats.ownerOf(chatId.data)
  if (!owner || owner.ownerId !== by.memberId) return { error: apiError('not_found') }
  c.access.requireObject({ ownerId: owner.ownerId })
  return { chatId: chatId.data, ownerId: owner.ownerId }
}

/** The answer to a guarded write: the chat, or 409 with the chat as it is now. */
async function revAnswer(c: HandlerContext, done: { ok: ChatRecord } | { conflict: ChatRecord } | null): Promise<Response> {
  if (done === null) return apiError('not_found')
  if ('conflict' in done) return apiError('conflict', { current: (await summaries(c, [done.conflict]))[0] })
  return apiJson((await summaries(c, [done.ok]))[0])
}

/** Route 25, `PUT /api/chats/:id/title` `{ title|null, ifRev }`. */
export const renameChat: Handler = async c => {
  const body = await readBody(c.request, ChatRenameInputSchema)
  if ('error' in body) return body.error
  const own = await ownChat(c)
  if ('error' in own) return own.error
  return revAnswer(c, await storesOf(c).chats.setTitle(own.chatId, own.ownerId, body.ok.title, body.ok.ifRev, writer(c)))
}

/** Route 26, `PUT /api/chats/:id/pin` `{ pinned, ifRev }`. */
export const pinChat: Handler = async c => {
  const body = await readBody(c.request, ChatPinInputSchema)
  if ('error' in body) return body.error
  const own = await ownChat(c)
  if ('error' in own) return own.error
  return revAnswer(c, await storesOf(c).chats.setPinned(own.chatId, own.ownerId, body.ok.pinned, body.ok.ifRev, writer(c)))
}

/**
 * Route 177, `POST /api/chats/:id/opened` (no body): the owner opened the chat now (the sidebar's not-read dot, on every device).
 * Their own chat only, a deleted one too (the trash opens it); anyone else's is 404 before the object check.
 */
export const openedChat: Handler = async c => {
  const own = await ownChat(c)
  if ('error' in own) return own.error
  const done = await storesOf(c).chats.markOpened(own.chatId, own.ownerId, writer(c))
  if (done === null) return apiError('not_found')
  return apiJson((await summaries(c, [done]))[0])
}

/**
 * Routes 27 and 28: 1 to 50 of the caller's chats, all or nothing (any id not theirs: 404, nothing changes). Each call
 * to the BrandAgent names, per chat, a D1 rev the chat really had while deleted (never a predicted one), and the
 * BrandAgent keeps the newest, so a delete's late call can't undo a later restore, nor the other way round.
 * - Delete: D1 first. Every delete moves the chats' rev, a repeated one too, and reads them back in the same
 *   transaction (each carries this delete's own rev). Then the BrandAgent cancels their queued turns and stops their
 *   running one (each through its own paths, ending in its final-state step) and refuses sends into them. That rev is
 *   newer than any restore that read the chat before it, so such a restore's D1 write no longer applies. A failed
 *   call answers an error; the retry is a new delete.
 * - Restore: only the chats read as deleted. The BrandAgent first, with the rev each was read at (the deletion being
 *   undone), then D1, in one statement that applies only while every one of them is still deleted at that rev. If any
 *   changed in between, none is flipped: 409. So a chat that is live in D1 is always live in the BrandAgent.
 * A restore that fails or answers 409 after its BrandAgent call leaves its chats deleted in D1 and restored in the
 * BrandAgent (hidden; route 29 still refuses sends from D1). The next delete or restore of them that answers 200 puts
 * the two back in step. A send already past route 29's D1 read can be admitted in a
 * restore's gap; if the restore's D1 write then fails or 409s, the turn runs in a chat deleted in D1 until the next
 * delete fences it (accepted: three overlapping requests). Internal submits and resumes read D1 themselves.
 */
function deleteOrRestore(deleted: boolean): Handler {
  return async c => {
    const by = actorOf(c.principal)
    if (!by) return apiError('forbidden')
    const body = await readBody(c.request, ChatIdsInputSchema)
    if ('error' in body) return body.error
    const ids = [...new Set(body.ok.ids)]
    const stores = storesOf(c)
    const states = await stores.chats.statesOf(ids)
    if (ids.some(id => states.get(id)?.ownerId !== by.memberId)) return apiError('not_found')
    c.access.requireObject({ ownerId: by.memberId })
    if (deleted) {
      const after = await stores.chats.markDeleted(ids, by.memberId, writer(c))
      await brandAgent(c.env).endChats(after.map(r => ({ id: r.id, rev: r.rev })))
      return apiJson({ items: await summaries(c, after) })
    }
    const toRestore = ids.filter(id => states.get(id)!.deleted).map(id => ({ id, rev: states.get(id)!.rev }))
    if (toRestore.length > 0) await brandAgent(c.env).restoreChats(toRestore)
    const done = await stores.chats.restore(toRestore, ids, by.memberId, writer(c))
    if (!done.applied) return apiError('conflict')
    return apiJson({ items: await summaries(c, done.records) })
  }
}

/** Route 27, `POST /api/chats/delete` `{ ids }`: also cancels the chats' queued turns and stops their running one. */
export const deleteChats: Handler = deleteOrRestore(true)
/** Route 28, `POST /api/chats/restore` `{ ids }`: sends into the chats are admitted again. */
export const restoreChats: Handler = deleteOrRestore(false)

/**
 * Route 49, `POST /api/chats/:id/session/reset` (4.7): the owner's explicit recovery from a damaged session. A fresh
 * session on the next turn; the history stays. Another person's chat is 404 before the object check.
 */
export const resetSession: Handler = async c => {
  const by = actorOf(c.principal)
  if (!by) return apiError('forbidden')
  const chatId = ChatIdSchema.safeParse(c.params.id)
  if (!chatId.success) return apiError('not_found')
  const chat = await storesOf(c).chats.ownerOf(chatId.data)
  if (!chat || chat.ownerId !== by.memberId || chat.deleted) return apiError('not_found')
  c.access.requireObject({ ownerId: chat.ownerId })
  const answer = await brandAgent(c.env).resetSession(chatId.data, by)
  return 'refused' in answer ? apiError(answer.refused.code, answer.refused.reason === undefined ? {} : { reason: answer.refused.reason }) : apiJson(answer)
}
