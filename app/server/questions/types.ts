// The question's input, its stored row and how a person sees it.
import { z } from 'zod'
import { ConnectProposalSchema, QUESTION_MAX_CHARS, QUESTION_MAX_STEPS, QUESTION_OPTION_MAX_CHARS, QuestionSchema } from '../../shared/contract/questions.ts'
import type { ConnectProposal, Question, QuestionStep } from '../../shared/contract/questions.ts'
import { StoredDeleteSchema, shownDelete } from './library-delete.ts'
import type { StoredDelete } from './library-delete.ts'

/** A question waits this long for an answer, then it expires. A job's 8-hour cap comes first. */
export const QUESTION_TTL_MS = 7 * 24 * 60 * 60_000

const StepInputSchema = z.object({
  question: z.string().trim().min(1).max(QUESTION_MAX_CHARS).describe('The question, in plain words, with what the person needs to know to answer it. At most 1000 characters.'),
  options: z.array(z.string().trim().min(1).max(QUESTION_OPTION_MAX_CHARS)).min(2).max(4)
    .refine(o => new Set(o).size === o.length, { message: 'An option is listed twice' })
    .describe('2 to 4 short, distinct answers the person can pick from. At most 200 characters each.'),
}).strict()

/**
 * `question_ask`'s input: 1 to 5 questions, each with 2 to 4 distinct options, shown as one card the person answers one
 * question at a time. The same schema checks the deferred call's input (`onDeferred`) and the call the SDK runs again on
 * the resume, so a question the tool would refuse is never asked. A call made before cards held several questions (one
 * `question` and its `options`, still waiting when this shipped) is read as a card of that one question, so its answer
 * still reaches it; `tools/list` shows only `questions`.
 */
export const QuestionAskInputSchema = z.preprocess(
  v => (typeof v === 'object' && v !== null && !('questions' in v) && 'question' in v
    ? { questions: [{ question: (v as { question: unknown }).question, options: (v as { options?: unknown }).options }] }
    : v),
  z.object({
    questions: z.array(StepInputSchema).min(1).max(QUESTION_MAX_STEPS)
      .describe('Every question you have for the person now, 1 to 5, in the order to ask them. They see one at a time and send their answers together.'),
  }).strict(),
)

/** Who a question is for: the chat's owner; a routine's creator; or, when the creator isn't an active member, every admin. */
export type AskedAs = 'owner' | 'creator' | 'admins'

export interface QuestionRow {
  [k: string]: string | number | null
  id: string; chat_id: string; turn_id: string; tool_use_id: string
  /** A member id, or `admins`. */
  asked_of: string; asked_as: AskedAs
  question: string; options_json: string
  /** A card of several questions: all of them (0908), else null. */
  steps_json: string | null
  /** Each answer of a card of several questions, once answered, else null. */
  answers_json: string | null
  state: Question['state']
  answer: string | null; answered_by: string | null; answered_at_ms: number | null
  created_at_ms: number; expires_at_ms: number; ended_at_ms: number | null; delivered_at_ms: number | null
  /** A connect card's proposal (0905), or null for any other question. */
  connect_json: string | null
  /** A connect card for the Admin alone (0960): 'me'; null is the whole team, or not a connect card. */
  connect_who: string | null
  /** A Library delete card's files (0916), or null for any other question. */
  delete_json: string | null
}

/** The person looking: their member id and role. */
export interface QuestionViewer { memberId: string; role: 'member' | 'admin' }

/** The question is this viewer's to see and answer: asked of them, or of every admin and they are one. */
export const askedOfViewer = (row: Pick<QuestionRow, 'asked_of'>, v: QuestionViewer): boolean =>
  row.asked_of === v.memberId || (row.asked_of === 'admins' && v.role === 'admin')

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

export const optionsOf = (row: Pick<QuestionRow, 'options_json'>): string[] => JSON.parse(row.options_json) as string[]

/** Every question of the card, in order: one for a card of one question. */
export const stepsOf = (row: Pick<QuestionRow, 'question' | 'options_json' | 'steps_json'>): QuestionStep[] =>
  row.steps_json === null ? [{ question: row.question, options: optionsOf(row) }] : JSON.parse(row.steps_json) as QuestionStep[]

/** Every answer of the card, in order, once answered (one for a card of one question); null before. */
export const answersOf = (row: Pick<QuestionRow, 'answer' | 'answers_json'>): string[] | null =>
  row.answer === null ? null : row.answers_json === null ? [row.answer] : JSON.parse(row.answers_json) as string[]

/** A connect card's proposal, checked again as it's read; null for any other question. */
export const connectOf = (row: Pick<QuestionRow, 'connect_json'>): ConnectProposal | null =>
  row.connect_json === null ? null : ConnectProposalSchema.parse(JSON.parse(row.connect_json))

/** A Library delete card's files, checked again as they're read; null for any other question. */
export const libraryDeleteOf = (row: Pick<QuestionRow, 'delete_json'>): StoredDelete | null =>
  row.delete_json === null ? null : StoredDeleteSchema.parse(JSON.parse(row.delete_json))

/** A card with its own two answers (a connect card, a Library delete card): it takes one of them, never own words. */
export const isChoiceCard = (row: Pick<QuestionRow, 'connect_json' | 'delete_json'>): boolean => row.connect_json !== null || row.delete_json !== null

/**
 * Whether the question takes one of its options only. Own words go only into a chat that is the answerer's to read
 * (decision 0032): their own, or the run chat of a routine they made. A question asked of every Admin sits in a system
 * routine's run chat, which other Admins read and which holds no person's words, or in the run chat of a creator who
 * isn't active; the resume would copy the words into that chat's tool calls and transcript.
 */
export const takesOptionsOnly = (row: Pick<QuestionRow, 'connect_json' | 'delete_json' | 'asked_as'>): boolean => isChoiceCard(row) || row.asked_as === 'admins'

/**
 * The contract's question for this viewer. `chatId` only for the chat's owner: an admin or a routine's creator asked
 * about a routine sees the question, never a chat.
 */
export function toQuestion(row: QuestionRow): Question {
  const connect = connectOf(row)
  const libraryDelete = libraryDeleteOf(row)
  return QuestionSchema.parse({
    id: row.id, state: row.state, question: row.question, options: optionsOf(row),
    ...(row.steps_json === null ? {} : { steps: stepsOf(row) }),
    ...(row.answers_json === null ? {} : { answers: answersOf(row) }),
    chatId: row.asked_as === 'owner' ? row.chat_id : null,
    askedAt: instant(row.created_at_ms), expiresAt: instant(row.expires_at_ms),
    answer: row.answer, answeredBy: row.answered_by, answeredAt: row.answered_at_ms === null ? null : instant(row.answered_at_ms),
    ...(connect === null ? {} : { connect }),
    ...(row.connect_who === null ? {} : { connectWho: row.connect_who }),
    ...(libraryDelete === null ? {} : { libraryDelete: shownDelete(libraryDelete) }),
    ...(takesOptionsOnly(row) ? { optionsOnly: true } : {}),
  })
}
