// A question the agent asked a person, with 2 to 4 options, or a card of 2 to 5 such questions the person answers one
// after another and sends together (`steps`). Admins asked about a routine see the question, never a private chat
// (`chatId` is null for them).
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { MemberIdSchema } from './members.ts'
import { QUESTION_ANSWER_MAX_CHARS, cleanOwnWords } from '../question-answers.ts'

/** A question's id: `q_` + 128 random bits (the deferred question's id shape). */
export const QuestionIdSchema = z.string().regex(/^q_[A-Za-z0-9_-]{22}$/)

export const QUESTION_MAX_CHARS = 1000
export const QUESTION_OPTION_MAX_CHARS = 200
/** The most questions one card holds. */
export const QUESTION_MAX_STEPS = 5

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

/** The most files one Library delete card lists: as many as one `library_search` answer holds. */
export const LIBRARY_DELETE_MAX = 25

/**
 * What a `library_delete` question asks to delete: the Library files as the server found them when the card was made,
 * in the order asked, each with the type badge and size the Library shows. A name is the file's own, typed by a person
 * or made by the agent: the card shows it as text, never as markup or an instruction.
 */
export const LibraryDeleteCardSchema = z.object({
  files: z.array(z.object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(400),
    type: z.string().min(1).max(8),
    size: z.string().min(1).max(16),
  }).strict()).min(1).max(LIBRARY_DELETE_MAX),
}).strict()
export type LibraryDeleteCard = z.infer<typeof LibraryDeleteCardSchema>

/** Distinct, so a choice's text names one option. */
const OptionsSchema = z.array(z.string().min(1).max(QUESTION_OPTION_MAX_CHARS)).min(2).max(4)
  .refine(o => new Set(o).size === o.length, { message: 'An option is listed twice' })

/** One question of a card: its words and its options. */
export const QuestionStepSchema = z.object({ question: z.string().min(1).max(QUESTION_MAX_CHARS), options: OptionsSchema }).strict()
export type QuestionStep = z.infer<typeof QuestionStepSchema>

export const QuestionSchema = z.object({
  id: QuestionIdSchema,
  state: QuestionStateSchema,
  /** The card's first question (its only one unless `steps` is set). */
  question: z.string().min(1).max(QUESTION_MAX_CHARS),
  options: OptionsSchema,
  /**
   * A card of several questions: all of them in order, the first being `question` and `options`. Absent for a card of
   * one question.
   */
  steps: z.array(QuestionStepSchema).min(2).max(QUESTION_MAX_STEPS).optional(),
  /** Once a card of several questions is answered: each one's answer, in order (`answer` is the first). */
  answers: z.array(z.string().max(QUESTION_ANSWER_MAX_CHARS)).min(2).max(QUESTION_MAX_STEPS).optional(),
  /** Null for a viewer who may not open the chat. */
  chatId: ChatIdSchema.nullable(),
  /** Its task's thread is in a Slack channel, where everyone reads what comes of the answer. */
  inChannel: z.literal(true).optional(),
  askedAt: InstantSchema,
  expiresAt: InstantSchema,
  /** Once answered: the option chosen, or the person's own words (`inOwnWords`, shared/question-answers.ts). */
  answer: z.string().max(QUESTION_ANSWER_MAX_CHARS).nullable(),
  answeredBy: MemberIdSchema.nullable(),
  answeredAt: InstantSchema.nullable(),
  /** Set on a connect card only: what it proposes. Its options are Connect and Not now. */
  connect: ConnectProposalSchema.optional(),
  /**
   * On a connect card for the Admin alone; absent is the whole team. It is what the card says and the choice the connect
   * dialog opens on, and grants nothing: the connection's owner is whoever sends the request that makes it. Beside
   * `connect` rather than in it: `connect` is strict, so a page from before this field would refuse the whole answer
   * that held it; here it drops it.
   */
  connectWho: z.literal('me').optional(),
  /** Set on a Library delete card only: the files it asks to delete. Its options are Delete and Keep. */
  libraryDelete: LibraryDeleteCardSchema.optional(),
  /** It takes one of its options only, so no card offers own words: the server would refuse them. */
  optionsOnly: z.literal(true).optional(),
})
export type Question = z.infer<typeof QuestionSchema>

/** `questions()`: the open questions asked of this person, oldest first. */
export const QuestionsListSchema = z.object({ items: z.array(QuestionSchema) })
export type QuestionsList = z.infer<typeof QuestionsListSchema>

const ChoiceSchema = z.object({ choice: z.string().min(1).max(QUESTION_OPTION_MAX_CHARS) }).strict()
const TextSchema = z.object({ text: z.string().refine(cleanOwnWords, { message: 'Empty, too long, or with hidden characters or spaces at either end' }) }).strict()

/**
 * `answerQuestion(id, answer)`: `choice` is one of the question's options, exactly; `text` is the person's own words
 * (not on a connect or a Library delete card, nor on a routine's question asked of every Admin), already clean (`cleanOwnWords`). Own words that are exactly an option count as that option.
 * A card of several questions takes `answers`, one of those for each of its questions, in order.
 */
export const AnswerQuestionInputSchema = z.union([
  ChoiceSchema,
  TextSchema,
  z.object({ answers: z.array(z.union([ChoiceSchema, TextSchema])).min(2).max(QUESTION_MAX_STEPS) }).strict(),
])

