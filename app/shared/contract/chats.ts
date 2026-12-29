// The contract for chats, their messages and pages. A chat belongs to the person who
// started it; lists page by `(last_at_ms DESC, id DESC)`, a chat's history by `pos DESC`.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { ChatMessageSchema } from './chat.ts'
import { ChatIdSchema, RunIdSchema, TurnIdSchema } from './chat-ids.ts'
import { IfRevSchema } from './members.ts'
import { CursorSchema } from './paging.ts'
import { ActiveRunSchema, CancelWhySchema, TurnFailureSchema, TurnFileSchema } from './runs.ts'
import { FileRefusalReasonSchema } from './attachments.ts'
import { ActionCardSchema } from './actions.ts'
import { QuestionSchema } from './questions.ts'

export { ChatIdSchema }
export type { ChatId } from './chat-ids.ts'

/** A chat's title: 1 to 200 characters. */
export const ChatTitleSchema = z.string().min(1).max(200)

/**
 * One chat in the list. `title` is what shows (the custom title, else the first question's); `running` while a run is
 * live. `at`: its last activity (its start, or its last turn's end). `openedAt`: when its owner last opened it (route
 * 177), null when they never did; a chat whose `at` is later has an answer they haven't seen.
 */
export const ChatSummarySchema = z.object({
  id: ChatIdSchema,
  title: ChatTitleSchema,
  customTitle: ChatTitleSchema.nullable(),
  pinned: z.boolean(),
  deleted: z.boolean(),
  at: InstantSchema,
  rev: z.number().int().min(1),
  running: z.boolean(),
  openedAt: InstantSchema.nullable(),
})
export type ChatSummary = z.infer<typeof ChatSummarySchema>

/** Where a stored message sits: its turn and run, its position in the chat (from 0) and when it was written. */
const stored = { turnId: TurnIdSchema, runId: RunIdSchema, pos: z.number().int().min(0), at: InstantSchema }
const [userMsg, agentMsg, eventMsg] = ChatMessageSchema.options

/**
 * How a turn ended when the chat has words for it, on its stored end row (an `event` with empty text): a failed turn
 * (`<turnId>.f`, with the question to ask again), a stopped or interrupted one, or a question that never ran (both
 * `<turnId>.x`). The client renders the words, the same as at the live `turn.finished` / `turn.cancelled`.
 */
export const TurnEndSchema = z.union([
  z.object({ failure: TurnFailureSchema, retryQuestion: z.string(), cheaper: z.string().optional() }),
  z.object({ outcome: z.enum(['stopped', 'interrupted']) }),
  z.object({ why: CancelWhySchema }),
])
export type TurnEnd = z.infer<typeof TurnEndSchema>

/**
 * A turn's file note on its stored row (an `event` with empty text), so a reload shows what the live stream did: a file
 * the agent made that wasn't saved (`file.refused`, `<turnId>.r.<name>`), or the chat's earlier files a run couldn't bring
 * back (`files.restored`'s `leftOut`, `<turnId>.l`). The client renders the words, with the live message's id.
 */
export const FileNoteSchema = z.union([
  z.object({ refused: z.object({ name: z.string(), reason: FileRefusalReasonSchema }) }),
  z.object({ leftOut: z.array(z.string()).min(1) }),
])
export type FileNote = z.infer<typeof FileNoteSchema>

/** A message as D1 keeps it: chat.ts's message plus where it sits (an end row also says how its turn ended, a note row which file note it is). */
export const StoredMessageSchema = z.discriminatedUnion('role', [
  userMsg.extend(stored), agentMsg.extend(stored), eventMsg.extend({ ...stored, end: TurnEndSchema.optional(), note: FileNoteSchema.optional() }),
])
export type StoredMessage = z.infer<typeof StoredMessageSchema>

/**
 * `GET /api/chats?cursor&limit&deleted`. `pinned` comes with the first page of the live list: every pinned chat older than
 * that page, newest first. They are apart from `items`, so they say nothing about where the page ends. Absent on any other page.
 */
export const ChatListSchema = z.object({ items: z.array(ChatSummarySchema), nextCursor: CursorSchema.nullable(), pinned: z.array(ChatSummarySchema).optional() })
export type ChatList = z.infer<typeof ChatListSchema>

/**
 * The cards the page's messages ask for, read with it so the chat draws them in its first frame: each `ask` part's action
 * card as the caller sees it (none for one they may not see), and each `question` part's question once it isn't open
 * (one asked on the page and not here is open, or can't be read).
 */
export const ChatPageCardsSchema = z.object({ actions: z.array(ActionCardSchema), settledQuestions: z.array(QuestionSchema), openQuestions: z.array(QuestionSchema).optional() })
export type ChatPageCards = z.infer<typeof ChatPageCardsSchema>

/**
 * `GET /api/chats/:id?cursor`: the chat, a page of its history (newest first), and its runs to attach to: the live run
 * and any ended run whose turns aren't all in D1 yet. `files`: every file the page's turns saved, oldest first (a turn
 * on two pages names its files on both). `cards`: absent from a server before it.
 */
export const ChatPageSchema = z.object({
  chat: ChatSummarySchema,
  messages: z.array(StoredMessageSchema),
  files: z.array(TurnFileSchema),
  nextCursor: CursorSchema.nullable(),
  runs: z.array(ActiveRunSchema),
  cards: ChatPageCardsSchema.optional(),
  /** The task is from Slack and is asked there, never here: the address of its conversation, or null while Inhouse doesn't work there. Absent for any other task. */
  slack: z.string().startsWith('https://slack.com/').nullable().optional(),
})
export type ChatPage = z.infer<typeof ChatPageSchema>

/** `PUT /api/chats/:id/title`: a custom title, or null to go back to the first question's. */
export const ChatRenameInputSchema = z.object({ title: ChatTitleSchema.nullable(), ifRev: IfRevSchema }).strict()

/** `PUT /api/chats/:id/pin`. */
export const ChatPinInputSchema = z.object({ pinned: z.boolean(), ifRev: IfRevSchema }).strict()

/** `POST /api/chats/delete` and `/restore`: 1 to 50 of the caller's chats (D1's 100 bound parameters a statement). */
export const ChatIdsInputSchema = z.object({ ids: z.array(ChatIdSchema).min(1).max(50) }).strict()
