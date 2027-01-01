// What a tool handler of the `inhouse` MCP server is: its input schema and its call. The call
// runs as the run's person only (`memberId` from the run token's grant, never from the arguments).
import type { KeyedBucket } from '../../db/r2-keys.ts'
import type { z } from 'zod'
import type { ProposedRule, RoutineCard } from '../../../shared/contract/chat.ts'
import type { NotifyDeps } from '../tools/notifications/deps.ts'
import type { ApprovalsWiring } from '../tools/approvals/index.ts'
import type { CheckBackAnswer, CheckBackAsk } from '../../do/brand-agent/check-back.ts'
import type { CheckOffDoor } from '../tools/routines/check-off.ts'
import type { ImageChoices } from '../../../shared/image-models.ts'
import type { FilesMarked } from '../../../shared/contract/runs.ts'
import type { ImagesChosen } from '../../do/brand-agent/ports.ts'
import type { ChoiceRefused } from '../../images/choose.ts'
import type { ImageRun, ImagesAsk, ImagesMade, ImagesRefused } from '../../images/make.ts'

/** Who and what a call runs for: the run token's grant (the egress), plus this call's clock and request id. */
export interface ToolScope {
  memberId: string
  chatId: string
  runId: string
  turnId: string
  nowMs: number
  /** Stamped on the rows a write changes (`req_id`). */
  requestId: string
  /**
   * The model's tool call this is: Claude Code's `_meta["claudecode/toolUseId"]` on `tools/call`, which
   * the CLI sets, not the model. Absent when the request carries none.
   */
  toolUseId?: string
  /** The tools (`mcp:<slug>`, `shopify:store`) the person switched off for the run's message (the run's grant). Absent: none. */
  connectionsOff?: readonly string[]
  /** The turn is the person's own message in their chat, no job's step (the run's grant). Absent: anything else. */
  personAsking?: true
  /** Others read this chat (slack/shared.ts): a tool uses and shows only what's the whole team's or this chat's. */
  othersRead?: true
  /** Aborts when the agent's request is closed (a Stop, or the engine gave up waiting). */
  signal?: AbortSignal
}

/** An MCP `CallToolResult` (2025-11-25): text the model reads, the same data as `structuredContent`, `isError` on a refusal. */
export interface ToolResult {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: true
}

/** The 31 tool names of the registry (agent-tools, plus `connect_propose`, `skill_save`, `member_find`, the three Library tools, `check_back`, the three supply tools and the three image tools); `tools/index.ts` checks at load that they equal the registry's. */
export const INHOUSE_TOOL_NAMES = [
  'memory_search', 'memory_save', 'memory_update', 'memory_forget', 'memory_list',
  'approval_request', 'approval_get', 'approval_list', 'approval_withdraw',
  'question_ask', 'connect_propose',
  'routine_create', 'routine_list', 'routine_update', 'routine_delete', 'routine_run_now',
  'history_search', 'history_read',
  'notification_send', 'member_find',
  'skill_save',
  'library_search', 'library_get', 'library_delete',
  'check_back',
  'supply_get', 'supply_save', 'purchase_order_close',
  'make_image', 'remove_background', 'show_images',
] as const
export type InhouseToolName = (typeof INHOUSE_TOOL_NAMES)[number]

/**
 * What each tool may do in a chat others read. `team`: it only ever gives the team's own things. `narrowed`: its handler
 * leaves out what's the person's alone (`ToolScope.othersRead`). `refused`: all it gives or keeps is theirs. A new tool is
 * decided here first.
 */
export const WHERE_OTHERS_READ: Record<InhouseToolName, 'team' | 'narrowed' | 'refused'> = {
  memory_search: 'narrowed', memory_save: 'narrowed', memory_update: 'narrowed', memory_forget: 'narrowed', memory_list: 'narrowed',
  approval_request: 'team', approval_get: 'narrowed', approval_list: 'narrowed', approval_withdraw: 'narrowed',
  question_ask: 'team', connect_propose: 'team',
  // A routine runs in a task of its own, as its maker and with their connections, so none is made, changed or run from here.
  routine_create: 'refused', routine_list: 'narrowed', routine_update: 'refused', routine_delete: 'refused', routine_run_now: 'refused',
  history_search: 'refused', history_read: 'refused',
  notification_send: 'team', member_find: 'team',
  skill_save: 'refused',
  library_search: 'team', library_get: 'team', library_delete: 'team',
  check_back: 'team',
  // The plan, the supply facts and the team's rules are the team's, the same for every member.
  supply_get: 'team', supply_save: 'team', purchase_order_close: 'team',
  // A picture is the team's, like any file the agent makes, and so are the Library files it may start from.
  make_image: 'team', remove_background: 'team', show_images: 'team',
}

/**
 * Whether a tool keeps or sends the agent's own words where other people or later tasks read them: the team's memory, a
 * routine's prompt, a skill, a notice. Once a chat has read a customer's details (db/customer-reads.ts) those are
 * refused there, so a name or an email never rides the agent's words out of the chat that asked. `open`: it reads, it
 * asks the person in this chat, or it keeps only fixed fields. A new tool is decided here first. Supply facts are refused
 * because the supplier name is free text the whole team reads. The image tools stay open: a made picture stays in its own
 * chat, and its prompt goes only to the image provider.
 */
export const AFTER_CUSTOMER_DETAILS: Record<InhouseToolName, 'open' | 'refused'> = {
  memory_search: 'open', memory_save: 'refused', memory_update: 'refused', memory_forget: 'open', memory_list: 'open',
  approval_request: 'open', approval_get: 'open', approval_list: 'open', approval_withdraw: 'open',
  question_ask: 'open', connect_propose: 'open',
  routine_create: 'refused', routine_list: 'open', routine_update: 'refused', routine_delete: 'open', routine_run_now: 'open',
  history_search: 'open', history_read: 'open',
  notification_send: 'refused', member_find: 'open',
  skill_save: 'refused',
  library_search: 'open', library_get: 'open', library_delete: 'open',
  check_back: 'open',
  supply_get: 'open', supply_save: 'refused', purchase_order_close: 'open',
  make_image: 'open', remove_background: 'open', show_images: 'open',
}
/** What the agent reads when one of them is refused. */
export const CUSTOMER_DETAILS_STAY_TEXT = "Not done: this chat read a customer's details, and those stay in the chat that asked. Nothing was saved or sent. Say so, and offer to do this in a new chat without the customer's details."

/** What a handler gets besides its arguments: the Worker's bindings it reads through (each area opens its own store). */
export interface ToolDeps {
  db: D1Database
  // notification_send's hub delivery, opaque here. Absent: Slack answers slack_unavailable.
  notify?: NotifyDeps
  // approval_request's wiring from the egress (the hub's accounts, the admission). Absent: refused.
  approvals?: ApprovalsWiring
  // The files bucket (Library and chat files) the Library tools read and copy through. Absent: they throw.
  bucket?: KeyedBucket
  // A routine the agent made or changed: its card in the asking turn (the egress's BrandAgent hop). Absent: no card.
  routineCard?: (scope: ToolScope, card: RoutineCard) => Promise<void>
  // A team rule the agent proposed: its card in the asking turn, as `routineCard`. Absent: no card.
  ruleCard?: (scope: ToolScope, rule: ProposedRule) => Promise<void>
  // check_back's hop to the turn's BrandAgent, which owns the chat's one check-back. Absent: the tool says it isn't available.
  checkBack?: (scope: ToolScope, ask: CheckBackAsk) => Promise<CheckBackAnswer>
  // Whether the answer to this chat's question may still act: false once the person stopped its task, or the turn that
  // takes it in (the egress's BrandAgent hop). Absent: a tool that gives an answer, or does what one allowed, throws.
  answerStands?: (scope: ToolScope, questionId: string) => Promise<boolean>
  // The one brand setting a tool may change, the tools the store check leaves out, and nothing else of the settings.
  // Absent: that change throws.
  checkOff?: CheckOffDoor
  // The image models (server/images/make.ts) and what the Admins chose for them, as it is now (null: switched off). Absent:
  // the image tools throw.
  images?: { choices(): Promise<ImageChoices | null>; make(scope: ImageScope, ask: ImagesAsk, choices: ImageChoices): Promise<ImagesMade | ImagesRefused>; cutOut(scope: ImageScope, images: readonly string[], choices: ImageChoices): Promise<ImagesMade | ImagesRefused>; choose(scope: ToolScope, images: readonly string[]): Promise<ImagesChosen | ChoiceRefused> }
}

/** An image call's scope: the tool's own, and whether the call said its pictures go in a file of this answer. */
export type ImageScope = ToolScope & Pick<ImageRun, 'forFile'>

/**
 * One tool's handler: its input schema (zod; `tools/list` shows it as JSON Schema, `tools/call` parses the arguments
 * with it) and its call. Each area folder exports `handlers: Partial<Record<InhouseToolName, ToolHandler>>` from its
 * `index.ts`; `tools/index.ts` composes them.
 */
export interface ToolHandler<S extends z.ZodType = z.ZodType> {
  input: S
  call(args: z.output<S>, scope: ToolScope, deps: ToolDeps): Promise<ToolResult>
}

/**
 * A tool's answer: readable text first, the data after it as JSON (MCP: structured content also goes in a text block).
 * The CLI (2.1.328) hands the model a tool's `structuredContent` in place of its text when both are given, so the words
 * go in it too, as `message`: what the real model reads is the server's words
 * and the data. A data field named `message` would hide them: refused loud.
 */
export function answer(text: string, data: Record<string, unknown>): ToolResult {
  if (Object.hasOwn(data, 'message')) throw new Error('tool answer: the data has its own `message`, which would hide the words')
  return { content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(data) }], structuredContent: { message: text, ...data } }
}

/** A refusal the agent can act on: what went wrong and how to fix the call. `error` is a stable code; `message` its words (as answer's). */
export function refusal(error: string, text: string): ToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { error, message: text }, isError: true }
}

/** The connection whose own answer a tool's result carries (never on the wire): the egress captures its tokens as that connection's. */
const resultSources = new WeakMap<ToolResult, string>()
/** `result`, marked as carrying `accountId`'s own answer. */
export function fromConnection(result: ToolResult, accountId: string): ToolResult {
  resultSources.set(result, accountId)
  return result
}
/** The connection whose own answer `result` carries, if any. */
export const resultSource = (result: ToolResult): string | undefined => resultSources.get(result)

/** What one connection's own answer is of a result that carries several: only its tokens in `text` are that connection's. */
export interface OwnPart { accountId: string; text: string }
const resultParts = new WeakMap<ToolResult, readonly OwnPart[]>()
/** `result`, marked with the parts that are a connection's own; the rest of it is nobody's, so one never takes another's data as its own. */
export function withOwnParts(result: ToolResult, parts: readonly OwnPart[]): ToolResult {
  resultParts.set(result, parts)
  return result
}
export const ownPartsOf = (result: ToolResult): readonly OwnPart[] => resultParts.get(result) ?? []

const resultFiles = new WeakMap<ToolResult, FilesMarked>()
/** `result`, saying which Library files its call deleted, so an open task that shows one follows. */
export function withMarkedFiles(result: ToolResult, files: FilesMarked): ToolResult {
  resultFiles.set(result, files)
  return result
}
export const markedFilesOf = (result: ToolResult): FilesMarked | undefined => resultFiles.get(result)

/** Types a handler's call from its own schema, then widens it for the area's map. */
export const tool = <S extends z.ZodType>(t: ToolHandler<S>): ToolHandler => t as unknown as ToolHandler
