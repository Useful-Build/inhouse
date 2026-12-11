// A question the agent asked a person, with 2 to 4 options. Admins
// asked about a routine see the question, never a private chat (`chatId` is null for them).
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { MemberIdSchema } from './members.ts'
import { QUESTION_ANSWER_MAX_CHARS, cleanOwnWords } from '../question-answers.ts'

/** A question's id: `q_` + 128 random bits (the deferred question's id shape). */
export const QuestionIdSchema = z.string().regex(/^q_[A-Za-z0-9_-]{22}$/)

export const QUESTION_MAX_CHARS = 1000
export const QUESTION_OPTION_MAX_CHARS = 200

export const QuestionStateSchema = z.enum(['open', 'answered', 'expired', 'closed'])
export type QuestionState = z.infer<typeof QuestionStateSchema>

/**
 * What a `connect_propose` question proposes: a catalog entry by its key (shared/catalog.ts names it, the browser reads
 * the entry), or an address the agent found, with its host as the server parsed it (plain ASCII, an `xn--` label as it
 * is). Nothing is fetched to make one: the browser checks the address only after an Admin's click.
 */
export const ConnectProposalSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('catalog'), catalogKey: z.string().regex(/^[a-z]{2,24}$/) }).strict(),
  z.object({
    kind: z.literal('address'),
    address: z.string().max(2048).regex(/^https:\/\/[a-z0-9.-]{1,253}(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/),
    host: z.string().regex(/^[a-z0-9.-]{1,253}$/),
  }).strict(),
])
export type ConnectProposal = z.infer<typeof ConnectProposalSchema>

export const QuestionSchema = z.object({
  id: QuestionIdSchema,
  state: QuestionStateSchema,
  question: z.string().min(1).max(QUESTION_MAX_CHARS),
  /** Distinct, so a choice's text names one option. */
  options: z.array(z.string().min(1).max(QUESTION_OPTION_MAX_CHARS)).min(2).max(4)
    .refine(o => new Set(o).size === o.length, { message: 'An option is listed twice' }),
  /** Null for a viewer who may not open the chat. */
  chatId: ChatIdSchema.nullable(),
  askedAt: InstantSchema,
  expiresAt: InstantSchema,
  /** Once answered: the option chosen, or the person's own words (`inOwnWords`, shared/question-answers.ts). */
  answer: z.string().max(QUESTION_ANSWER_MAX_CHARS).nullable(),
  answeredBy: MemberIdSchema.nullable(),
  answeredAt: InstantSchema.nullable(),
  /** Set on a connect card only: what it proposes. Its options are Connect and Not now. */
  connect: ConnectProposalSchema.optional(),
})
export type Question = z.infer<typeof QuestionSchema>

/** `questions()`: the open questions asked of this person, oldest first. */
export const QuestionsListSchema = z.object({ items: z.array(QuestionSchema) })
export type QuestionsList = z.infer<typeof QuestionsListSchema>

/**
 * `answerQuestion(id, answer)`: `choice` is one of the question's options, exactly; `text` is the person's own words
 * (not on a connect card), already clean (`cleanOwnWords`). Own words that are exactly an option count as that option.
 */
export const AnswerQuestionInputSchema = z.union([
  z.object({ choice: z.string().min(1).max(QUESTION_OPTION_MAX_CHARS) }).strict(),
  z.object({ text: z.string().refine(cleanOwnWords, { message: 'Empty, too long, or with hidden characters or spaces at either end' }) }).strict(),
])
export type AnswerQuestionInput = z.infer<typeof AnswerQuestionInputSchema>

