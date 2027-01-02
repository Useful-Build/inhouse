// Routes 140 and 141: the open questions asked of this person, and answering one. Members and
// Admins only (the matrix); whose question it is is the question's own rule (`asked_of`: this member, or every admin).
// Both read the BrandAgent's waits, so a question whose turn no longer waits on it is withdrawn, never answered.
import { AnswerQuestionInputSchema, QuestionIdSchema, QuestionSchema, QuestionsListSchema } from '../../shared/contract/questions.ts'
import { personViewer, readBody, readQuery, storesOf } from '../db/handler-kit.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { HandlerContext } from '../routes.ts'
import { apiError, apiJson } from '../http.ts'
import { answerQuestion, openQuestions, settledQuestion } from '../questions/flow.ts'
import type { QuestionAgent } from '../questions/flow.ts'
import { tellClosed } from '../questions/agent.ts'
import { toQuestion } from '../questions/types.ts'
import { z } from 'zod'

/** The BrandAgent's waits and resume, over its RPC. */
function agentOf(c: Pick<HandlerContext, 'env' | 'ctx' | 'requestId'>): QuestionAgent {
  const agent = brandAgent(c.env)
  return {
    waits: chatIds => agent.questionWaits(chatIds), resume: (chatId, questionId, answeredAtMs) => agent.questionResume(chatId, questionId, answeredAtMs),
    // After the response: the tabs' notice never holds up the person's own answer.
    closed: async () => c.ctx.waitUntil(tellClosed(agent, c.requestId)()),
  }
}

/**
 * Route 140, `GET /api/questions`: `{ items }`, the open questions asked of this person, oldest first. With
 * `?settled=<id>`: that one question once it isn't open, if it was asked of this person (`settledQuestion`), or no items,
 * so a chat's card can say how it ended after a reload.
 */
export async function listQuestions(c: HandlerContext): Promise<Response> {
  const query = readQuery(c.request, z.object({ settled: QuestionIdSchema.optional() }).strict())
  if ('error' in query) return query.error
  if (query.ok.settled !== undefined) {
    const row = await settledQuestion(storesOf(c).questions, personViewer(c), query.ok.settled)
    return apiJson(QuestionsListSchema.parse({ items: row === null ? [] : [toQuestion(row)] }))
  }
  const rows = await openQuestions(storesOf(c).questions, agentOf(c), personViewer(c), c.nowMs)
  const inChannel = await storesOf(c).slack.readByOthers(rows.map(r => r.chat_id))
  return apiJson(QuestionsListSchema.parse({ items: rows.map(r => ({ ...toQuestion(r), ...(inChannel.has(r.chat_id) ? { inChannel: true } : {}) })) }))
}

/**
 * Route 141, `POST /api/questions/:id/answer` `{ choice }` or `{ text }` (the person's own words), or `{ answers }` (one
 * per question, for a card of several): the answered question.
 * 404 for a question not asked of this person; 400 for a choice that isn't one of its options, or own words on a connect
 * card or a routine's question asked of every Admin; 409 with `current` when it was answered by someone else, or
 * expired or was withdrawn (its `state` says which); 503 when the answer is kept but the waiting turn couldn't be
 * reached (the same answer again resumes it).
 */
export async function answerQuestionRoute(c: HandlerContext): Promise<Response> {
  const id = QuestionIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, AnswerQuestionInputSchema)
  if ('error' in body) return body.error
  const viewer = personViewer(c)
  const out = await answerQuestion(storesOf(c).questions, agentOf(c), {
    id: id.data, answer: body.ok, viewer, at: { actorId: viewer.memberId, requestId: c.requestId, nowMs: c.nowMs },
  })
  if ('ok' in out) return apiJson(QuestionSchema.parse(toQuestion(out.ok)))
  if ('unavailable' in out) return apiError('unavailable')
  if (out.refused === 'not_found') return apiError('not_found')
  if (out.refused === 'invalid') return apiError('invalid')
  return apiError('conflict', out.current ? { current: toQuestion(out.current) } : {})
}
