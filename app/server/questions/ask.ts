// Asking. The runner deferred the main agent's lone `question_ask`, `connect_propose` or `library_delete` (runner/src/guards/defer.ts),
// the checkpoint left the chat waiting, and the BrandAgent's `deferred-hook:<questionId>` task calls this hook, the
// `onDeferred` (retried until it answers ok). It makes the one question for that call, tells the people asked, arms
// the 7-day expiry and puts the question's card in the asking turn. Idempotent: a retry, or the same call deferred again, never asks twice.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { stmt, storage } from '../db/sql.ts'
import type { DeferredQuestion, OnDeferredHook } from '../do/brand-agent/ports.ts'
import type { TaskContext } from '../do/brand-agent/scheduler.ts'
import type { ConnectProposal, QuestionStep } from '../../shared/contract/questions.ts'
import { libraryStore } from '../files/store.ts'
import { CONNECT_OPTIONS, CONNECT_TOOL, ConnectProposeInputSchema, mayShowConnectCard, proposalOf } from './connect.ts'
import { DELETE_OPTIONS, LIBRARY_DELETE_TOOL, LibraryDeleteInputSchema, deleteCardOf, deleteQuestion } from './library-delete.ts'
import type { StoredDelete } from './library-delete.ts'
import { questionStore } from './store.ts'
import type { QuestionStore } from './store.ts'
import { QUESTION_TTL_MS, QuestionAskInputSchema } from './types.ts'
import type { AskedAs } from './types.ts'

/** A tool a deferral asks a question for, with `CONNECT_TOOL` and `LIBRARY_DELETE_TOOL` (the runner defers nothing else). */
export const QUESTION_TOOL = 'mcp__inhouse__question_ask'

/**
 * What a deferred call asks: the (first) question's words and options, every question of a card of several, for a
 * connect card what it proposes, and for a Library delete card its files.
 */
interface Ask { question: string; options: readonly string[]; steps?: QuestionStep[]; connect?: ConnectProposal; connectWho?: 'me'; libraryDelete?: StoredDelete }

/** The Library delete card this deferred call asks for, or null: a routine's run, an input the tool would refuse, or an id that isn't a live Library file. */
async function deleteAskOf(q: DeferredQuestion, ctx: TaskContext): Promise<Ask | null> {
  if (q.ownerId === SYSTEM_MEMBER_ID) return null
  const input = LibraryDeleteInputSchema.safeParse(q.input)
  if (!input.success) return null
  const card = await deleteCardOf(libraryStore({ db: ctx.env.DB, bucket: ctx.env.FILES }), input.data.file_ids)
  return 'missing' in card ? null : { question: deleteQuestion(card.ok.files.length), options: DELETE_OPTIONS, libraryDelete: card.ok }
}

/**
 * The question this deferred call asks, or null when it asks none: another tool, an input the tool would refuse, a
 * connect proposal this chat may not be shown (connect.ts `mayShowConnectCard`), or a Library delete that gets no card
 * (library-delete.ts).
 */
async function askOf(q: DeferredQuestion, ctx: TaskContext, store: QuestionStore): Promise<Ask | null> {
  if (q.toolName === QUESTION_TOOL) {
    const input = QuestionAskInputSchema.safeParse(q.input)
    if (!input.success) return null
    const [first, ...rest] = input.data.questions
    return { question: first!.question, options: first!.options, ...(rest.length === 0 ? {} : { steps: input.data.questions }) }
  }
  if (q.toolName === LIBRARY_DELETE_TOOL) return deleteAskOf(q, ctx)
  if (q.toolName !== CONNECT_TOOL) return null
  const input = ConnectProposeInputSchema.safeParse(q.input)
  if (!input.success) return null
  const p = proposalOf(input.data)
  if ('refused' in p) return null
  const may = await mayShowConnectCard({
    db: ctx.env.DB, sql: ctx.sql, chatId: q.chatId, turnId: q.turnId, ownerId: q.ownerId,
    cardsSince: sinceMs => store.connectCardsSince(q.chatId, sinceMs, q.questionId),
  })
  return may ? { question: p.ok.question, options: CONNECT_OPTIONS, connect: p.ok.proposal, ...(p.ok.connectWho === undefined ? {} : { connectWho: p.ok.connectWho }) } : null
}

export const EXPIRY_KIND = 'question-expiry'
export const expiryTaskId = (questionId: string): string => `${EXPIRY_KIND}:${questionId}`

/**
 * Who a question in this chat is for: the chat's owner; in a routine's chat (`m_system`) the routine's creator
 * while they're an active person, else every admin (the first answer wins).
 */
export async function whoToAsk(db: D1Database, ownerId: string, chatId: string): Promise<{ askedOf: string; askedAs: AskedAs }> {
  if (ownerId !== SYSTEM_MEMBER_ID) return { askedOf: ownerId, askedAs: 'owner' }
  const s = stmt(
    `SELECT r.creator_id AS creator, m.kind AS kind, m.status AS status FROM routine_slots s JOIN routines r ON r.id = s.routine_id
      LEFT JOIN members m ON m.id = r.creator_id WHERE s.chat_id = ? ORDER BY s.claimed_at_ms DESC LIMIT 1`, chatId)
  const r = await storage('D1', () => db.prepare(s.sql).bind(...s.params).first<{ creator: string; kind: string | null; status: string | null }>())
  if (r && r.kind === 'person' && r.status === 'active') return { askedOf: r.creator, askedAs: 'creator' }
  return { askedOf: 'admins', askedAs: 'admins' }
}

/** The BrandAgent's `onDeferred` (compose.ts). */
export const questionOnDeferred: OnDeferredHook = async (q, ctx) => {
  // Only `question_ask`, `connect_propose` and `library_delete` are ever deferred; anything else, an input the tool would
  // refuse, or a card this chat may not be shown, is let run on a resume, where the tool answers it (a refusal the agent
  // can read). The chat never waits on a question nobody can see.
  const db = ctx.env.DB
  const store = questionStore({ db })
  const before = await store.byToolUse(q.chatId, q.toolUseId)
  if (before !== null && before.id !== q.questionId) {
    // The same call deferred again on its resume: its question is already there; the call runs and reads it.
    await ctx.resumeDeferred(q.chatId, 'deny', q.questionId)
    return { ok: true }
  }
  let expiresAtMs = before?.expires_at_ms
  // A hook run again after its question was stored (a retry, a revive) asks nothing anew: what the card may show was
  // settled when it was made, and a file deleted since must not turn a card the person can see into a call let run.
  if (expiresAtMs === undefined) {
    const ask = await askOf(q, ctx, store)
    if (ask === null) {
      await ctx.resumeDeferred(q.chatId, 'deny', q.questionId)
      return { ok: true }
    }
    expiresAtMs = ctx.nowMs + QUESTION_TTL_MS
    const who = await whoToAsk(db, q.ownerId, q.chatId)
    await store.create({
      id: q.questionId, chatId: q.chatId, turnId: q.turnId, toolUseId: q.toolUseId, ...who,
      question: ask.question, options: [...ask.options], createdAtMs: ctx.nowMs, expiresAtMs,
      ...(ask.steps === undefined ? {} : { steps: ask.steps }), ...(ask.connect === undefined ? {} : { connect: ask.connect }), ...(ask.connectWho === undefined ? {} : { connectWho: ask.connectWho }),
      ...(ask.libraryDelete === undefined ? {} : { libraryDelete: ask.libraryDelete }),
    }, { actorId: q.ownerId, requestId: `question-${crypto.randomUUID()}`, nowMs: ctx.nowMs })
  }
  ctx.scheduler.ensure({ id: expiryTaskId(q.questionId), kind: EXPIRY_KIND, dueAtMs: expiresAtMs })
  // The chat shows the question where it was asked (once per question, so a retry adds no second card).
  ctx.agent.questionAsked(q.turnId, q.chatId, q.questionId)
  return { ok: true }
}
