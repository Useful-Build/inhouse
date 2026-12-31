// Chats: the parts of an answer, the messages, the seed turns and the chat list.
import { z } from 'zod'
import { ClockTimeSchema, InstantSchema, StageSchema } from './common.ts'
import { TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX } from '../protocol/tool-links.ts'
import { ActionIdSchema } from './actions.ts'
import { QuestionIdSchema } from './questions.ts'
import { StepsSummarySchema } from './trace.ts'

/** `fileId`: the chat file behind the chip (route 41 downloads it); a file only the composer holds has none. `pending`: the real client's composer holds the file itself under this key and uploads it when the message is sent. */
export const AttachmentSchema = z.object({ name: z.string(), meta: z.string(), icon: z.string(), fileId: z.string().optional(), pending: z.string().optional() })
export type Attachment = z.infer<typeof AttachmentSchema>

export const TablePartSchema = z.object({
  title: z.string(),
  summary: z.string(),
  /** Material Symbols name for the header. Default: a delivery truck. */
  icon: z.string().optional(),
  rows: z.array(z.object({ order: z.string(), age: z.string(), why: z.string(), value: z.string() })),
  sources: z.array(z.string()),
})
export type TablePart = z.infer<typeof TablePartSchema>

export const RoutineCardSchema = z.object({
  /** The agent's own id for the routine, as on RoutineDef. */
  id: z.string(),
  name: z.string(),
  freq: z.string(),
  day: z.string(),
  /** The time of day it runs, in the brand's time zone. */
  time: ClockTimeSchema,
  /** All its times of day, earliest first (2 to 6), only when it runs more than once a day. */
  times: z.array(ClockTimeSchema).min(2).max(6).optional(),
  /** When it runs next. */
  next: InstantSchema,
  note: z.string(),
  /**
   * False when the routine is off as the agent left it (made off, a person switched it off, or the agent paused it);
   * missing reads as on.
   */
  enabled: z.boolean().optional(),
  /**
   * The demo: the person's original request. The product no longer sends it, and never shows a stored card's: there it is
   * the instruction, written for the agent.
   */
  what: z.string().optional(),
  /** What it does, in one plain sentence for a person. Missing when the routine has none. */
  description: z.string().optional(),
  /** What the agent did with it in this chat; missing reads as created. */
  change: z.enum(['created', 'updated']).optional(),
  /** Revision of this routine once a write moved it (delete, restore, regenerate); missing means its first. */
  rev: z.number().int().min(1).optional(),
})
export type RoutineCard = z.infer<typeof RoutineCardSchema>

/**
 * What the agent proposed for the team's memory in this turn, in the words it had then: a new rule (`text`), new words for
 * one that counts (`was`: the words they'd replace), or a request to retire one (`text`: its words). The card reads how it
 * stands by `key` and `rev`, the fact's revision while exactly this waits.
 */
export const ProposedRuleSchema = z.object({
  key: z.string(),
  rev: z.number().int().min(1),
  text: z.string(),
  was: z.string().optional(),
  retiring: z.literal(true).optional(),
})
export type ProposedRule = z.infer<typeof ProposedRuleSchema>

export const SkillCardSchema = z.object({ name: z.string(), desc: z.string(), tools: z.string(), mode: z.string() })
export type SkillCard = z.infer<typeof SkillCardSchema>

/** One part of the agent's reply. Matches the README's MessagePart list. */
export const MessagePartSchema = z.discriminatedUnion('type', [
  /**
   * `linksChecked`: the egress checked this text's web addresses before it was stored; the chat prints a blocked link's address only then.
   * `toolLinks`: the addresses in this text a connected tool returned in the chat as links of its own, each spelled
   * exactly as the tool gave it (shared/protocol/tool-links.ts); the chat draws only those as tool links.
   */
  z.object({ type: z.literal('text'), text: z.string(), linksChecked: z.literal(true).optional(), toolLinks: z.array(z.string().max(TOOL_LINK_MAX_CHARS)).max(TOOL_LINKS_MAX).optional() }),
  z.object({ type: z.literal('table'), table: TablePartSchema }),
  z.object({ type: z.literal('approval'), problemId: z.string() }),
  z.object({ type: z.literal('routine'), routine: RoutineCardSchema }),
  z.object({ type: z.literal('skill'), skill: SkillCardSchema }),
  z.object({ type: z.literal('workRow'), text: z.string(), at: InstantSchema }),
  z.object({ type: z.literal('notInThisStage'), text: z.string() }),
  z.object({ type: z.literal('error'), text: z.string(), retryQuestion: z.string() }),
  /** Questions to ask next, offered as chips under an answer the agent couldn't give. */
  z.object({ type: z.literal('suggestions'), questions: z.array(z.string()) }),
  /** An action the agent proposed: the card loads `action(actionId)` and reloads on `action.updated`. */
  z.object({ type: z.literal('ask'), actionId: ActionIdSchema }),
  /** A question the agent asked: the card is the person's to answer here, and reloads on `question.updated`. */
  z.object({ type: z.literal('question'), questionId: QuestionIdSchema }),
  /** A team rule the agent proposed: an admin approves or rejects it here, and anyone else sees how it stands. */
  z.object({ type: z.literal('memory'), rule: ProposedRuleSchema }),
])
export type MessagePart = z.infer<typeof MessagePartSchema>

export const ChatMessageSchema = z.discriminatedUnion('role', [
  /** `at`: when the person sent it (the thread's time markers). Sample turns and messages saved before it existed have none. */
  z.object({ id: z.string(), role: z.literal('user'), text: z.string(), quote: z.string().optional(), atts: z.array(AttachmentSchema).optional(), at: InstantSchema.optional() }),
  /**
   * `model` (the model id from models.json, shown by its label) and `at` (when it answered) are set
   * on answers given in this session; seed answers have neither. Phase 1 stamps them in the store; in phase 2 the agent
   * fills them in on each `part` event. `steps`: on a stored page (route 24), the summary of the `trace` turn's steps, so
   * its steps row is final before the trace is read; absent on a live message, and on a stored one the agent had none for
   * (the client then reads the trace).
   */
  z.object({
    id: z.string(), role: z.literal('agent'), part: MessagePartSchema, trace: z.string(), model: z.string().optional(), at: InstantSchema.optional(),
    steps: StepsSummarySchema.optional(),
  }),
  z.object({ id: z.string(), role: z.literal('event'), text: z.string() }),
])
export type ChatMessage = z.infer<typeof ChatMessageSchema>

/** One turn of the seed conversation. `stage` limits an agent turn to that stage. */
export const SeedTurnSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), text: z.string() }),
  z.object({ role: z.literal('agent'), stage: StageSchema.optional(), trace: z.string(), model: z.string(), parts: z.array(MessagePartSchema) }),
])
export type SeedTurn = z.infer<typeof SeedTurnSchema>

/** One chat in the sidebar and in See all. Its messages are the turns, then whatever the person adds. */
export const ChatThreadSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** When it was last active: what the list's newest-first order and its day groups follow. */
  at: InstantSchema,
  /**
   * When the person last opened it, as the server keeps it (any device); null when they never did. A chat whose `at` is
   * later has an answer they haven't read.
   */
  openedAt: InstantSchema.nullable(),
  turns: z.array(SeedTurnSchema),
})
export type ChatThread = z.infer<typeof ChatThreadSchema>

export const ChatDataSchema = z.object({
  /** Every chat, newest first. */
  chats: z.array(ChatThreadSchema),
})
export type ChatData = z.infer<typeof ChatDataSchema>
