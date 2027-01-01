// Domain types for the Inhouse app. The mock agent and (later) the real
// agent client both implement AgentClient, so swapping touches one module.
// Every value and event AgentClient returns is a zod schema in shared/contract; the types here are inferred from those
// schemas, so each is defined once. What stays here: the client interface, its inputs, the error class and constants.
import type { Stage, StageIndex, Scenario, AgentErrorCode, Instant } from '../../shared/contract/common'
import type { RoutineRun } from '../../shared/contract/routine'
import type { ResultsAnswer } from '../../shared/contract/results'
import type { RoutineRunHistory } from '../../shared/contract/routines'
import type { Trace } from '../../shared/contract/trace'
import type { ModelMode } from '../../shared/contract/model'
import type { LibraryFile } from '../../shared/contract/library'
import type { ApproveResult, SetAsideReason, AgentState } from '../../shared/contract/state'
import type { AgentNotice, AgentNotification } from '../../shared/contract/notice'
import type { AgentData } from '../../shared/contract/data'
import type { ProposalStanding, WaitingMemory } from '../../shared/contract/memory-approvals'
import type { ErrorReason, ResourceKey } from '../../shared/contract/common'
import type { LiveList } from '../../shared/contract/keys'
import type { Me } from '../../shared/contract/me'
import type { DictationEngine } from '../dictation/engine'
import type { AvailableChannels, NotifyChannelList, PutNotifyChannels } from '../../shared/contract/notify-slack'
import type { PutSlackTeammate, SlackTeammate, TeammateChannelChoices } from '../../shared/contract/slack'
import type { InviteInput, MemberRole } from '../../shared/contract/members'
import type { CreateChatInput, SendPriority } from '../../shared/contract/requests'
import type { ActiveRun, SendTurnResult } from '../../shared/contract/runs'
import type { ChatList } from '../../shared/contract/chats'
import type { AttachmentRef } from '../../shared/contract/attachments'
import type { FilesMarked, LiveFrame } from '../../shared/contract/runs'
import type { ActionAnswerTotals, ActionCard, ActionChoice, ActionFilter, ActionItemsPage, ActionResolution } from '../../shared/contract/actions'
import type { Permission } from '../../shared/contract/permissions'
import type { CeilingList, CeilingRow, UpdateCeilingInput } from '../../shared/contract/ceiling'
import type { ToolList } from '../../shared/contract/tools'
import type { AddCheckRule, AddedCheckRule, CheckRule } from '../../shared/contract/check-rules'
import type { Question } from '../../shared/contract/questions'
import type { QuestionReply } from '../../shared/question-answers'
import type { Job } from '../../shared/contract/jobs'
import type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCheckResult, ConnectionCredentialInput, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer, ConnectionTrustedInput, ConnectionTrustedResult, DetectAnswer, PrepareConnectionInput, UpdateConnectionInput,
} from '../../shared/contract/connections'

export type { Stage, StageIndex, Scenario, Effort, AgentErrorCode, ErrorReason, ResourceKey, ResourceStatus, Instant, Money, ClockTime, Prose } from '../../shared/contract/common'
export type { AgentMeta } from '../../shared/contract/meta'
/** The lists `refresh` reads again (the resource each shows by): the ones the agent's work fills, and what a live notice names. */
export type RefreshList = Extract<ResourceKey, 'library' | 'problems' | 'activity' | 'notifications' | 'skills' | 'routines' | 'memory' | 'tools' | 'chat' | 'members' | 'meta' | 'usage' | 'audit'>
/** What can go stale behind an open page (`onChanged`): a list a live notice names, or the audit log, which any change to what the team shares may add a line to. */
export type LiveRead = LiveList | 'audit'

/** What the app does with the live notices (`live`): follow a run of this person's that started, and catch up after a gap. */
export interface LiveHandlers {
  /** A run of this person's started (another tab, or a chat a question's answer resumed). */
  runStarted(run: { runId: string; chatId: string }): void
  /** Files were deleted from the Library or restored to it, by anyone: the tasks that show them follow at once. */
  filesMarked(files: FilesMarked): void
  /** Every list was read again after a gap (the socket reconnected, the window came back): read the active runs again too. */
  caughtUp(): void
  /** A run can't be followed (the socket couldn't open or send, or the server refused the run). `what` is words of ours, `e` carries the detail. */
  trouble(what: string, e: unknown): void
}
export type { ProblemSource, ProblemFact, Draft, DraftItem, Problem } from '../../shared/contract/problem'
export type { AvailableChannel, AvailableChannels, NotifyChannel, NotifyChannelList, PutNotifyChannels } from '../../shared/contract/notify-slack'
export type { PutSlackTeammate, SlackTeammate, TeammateChannelChoices } from '../../shared/contract/slack'
export type { ToolDetail, CatalogTool, ToolChannel, ToolList, ToolRead, ToolSetup, ToolsData } from '../../shared/contract/tools'
export type { RoutineDef, RoutineRun } from '../../shared/contract/routine'
export type { RoutineHistoryRun, RoutineRunHistory, RoutineRunOutcome } from '../../shared/contract/routines'
export type { BrandSkillVisibility, SkillDef, SkillReference, SkillSuggestion } from '../../shared/contract/skill'
import type { BrandSkillVisibility } from '../../shared/contract/skill'
export type { StepOutcome, StepsSummary, TraceStepKind, TraceStep, Trace } from '../../shared/contract/trace'
export type { ModelMode } from '../../shared/contract/model'
export type { MemoryLine, MemoryData } from '../../shared/contract/memory'
export type { ProposalStanding, WaitingMemory } from '../../shared/contract/memory-approvals'
export type { UsageRow, UsageData } from '../../shared/contract/usage'
export type { PeopleData, ApprovalRule, Approver } from '../../shared/contract/people'
export type { MemberRecord, MemberRole, MemberId, InviteInput } from '../../shared/contract/members'
export type { Me, Role, Can, CanKey } from '../../shared/contract/me'
export type { CreateChatInput, DemoContext, SendPriority } from '../../shared/contract/requests'
export type { ActiveRun, SendTurnResult, TurnFailure, PauseState } from '../../shared/contract/runs'
export type { ChatSummary, ChatList } from '../../shared/contract/chats'
export type { AttachmentRef } from '../../shared/contract/attachments'
export type { ActivityLine } from '../../shared/contract/activity'
export type { AuditEntry, AuditLine } from '../../shared/contract/audit'
export type { Attachment, TablePart, ProposedRule, RoutineCard, SkillCard, SeedTurn, ChatThread, ChatData } from '../../shared/contract/chat'
export type { ChatEvent, ChatMessage, ChatPage, MessagePart, RoutineRunChat, RunEvent, RunFrame, StoredMessage } from './read-parts'
import type { ChatPage, RoutineRunChat, RunFrame } from './read-parts'
export type { LiveFrame } from '../../shared/contract/runs'
export type { LibraryKind, LibraryPlace, DocPreview, LibraryLink, LibraryFile } from '../../shared/contract/library'
export type { ApprovalRecord, ApproveResult, StampRecord, SetAsideReason, SetAsideRecord, AgentState } from '../../shared/contract/state'
export type { AgentNotice, NoticePage, AgentNotification } from '../../shared/contract/notice'
export type { AgentData } from '../../shared/contract/data'
export type { ActionCard, ActionChoice, ActionFilter, ActionItem, ActionItemsPage, ActionKind, ActionResolution, ActionState, ActionStep, AnswerFrom } from '../../shared/contract/actions'

/**
 * What a batch's answer covers: items 1 to `upTo` and their totals, exactly as the card that was
 * answered showed them. The server refuses it (a conflict: its totals changed) when they no longer match.
 */
export interface BatchCovers { upTo: number; totals: ActionAnswerTotals }
/** What an answer says the card showed: a batch's items, or how many steps a whole fix has. */
export type AnswerCovers = BatchCovers | { steps: number }
export type { Guardrail, Permission, PermissionHolder } from '../../shared/contract/permissions'
export type { CeilingList, CeilingMeasure, CeilingRow, CeilingValues, UpdateCeilingInput } from '../../shared/contract/ceiling'
export type { Question } from '../../shared/contract/questions'
export type { Job, JobOutcome, JobProgress, JobState } from '../../shared/contract/jobs'
export type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCheckResult, ConnectionCredentialInput, ConnectionDestinations, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer,
  DetectAnswer, PrepareConnectionInput, UpdateConnectionInput,
} from '../../shared/contract/connections'

/** How route 168 is read: see `tools`. */
export type ConnectionToolsView = { stored?: true; brief?: true }

/**
 * The team's rules for the store check, which a Member and an Admin list, add and remove alike. Each takes effect at the
 * next check. No notices: the screen says a refusal.
 */
export interface CheckRulesClient {
  /** Route 191: the open rules, newest first. */
  list(): Promise<CheckRule[]>
  /** Route 192: one more, or the same one already open. Rejects with RULES_FULL (error-codes.ts) at the most a check can follow. */
  add(rule: AddCheckRule): Promise<AddedCheckRule>
  /** Route 193. One already removed is no refusal. */
  remove(id: string): Promise<void>
}

/**
 * Connecting a tool by address, for the Admins' Tools screens (routes 160 to 169). Plain calls: a
 * refusal rejects with an `AgentError` (its reason one of the fixed plain reasons, or a route not built yet) and
 * sends no notice; the screen says it in its own sentence. Nothing here returns a credential: `giveCredential` resolves with
 * nothing. The demo refuses every one (it shows only what a brand's people see).
 */
export interface ConnectionsClient {
  /** Route 160: asks an address what it needs, with no credential. */
  detect(url: string): Promise<DetectAnswer>
  /** Route 161: prepares the connection; it waits for its login, key or review as its state says. */
  prepare(input: PrepareConnectionInput): Promise<ConnectionDetail>
  /** Route 162: the connection as the hub says it stands now. */
  read(id: string): Promise<ConnectionDetail>
  /**
   * Route 163: its name and what it's for (each left out stays), at the revision read; then the tools are read again, so
   * the Tools list and the page's header show the new words. A stale revision is `conflict`.
   */
  update(id: string, input: UpdateConnectionInput): Promise<ConnectionDetail>
  /**
   * Route 178: a small model's one-sentence draft of what it's for, from its tools' names and descriptions. Nothing is
   * saved: the screen shows it, and `update` saves it once the Admin confirms. No draft (a failure, a slow model) is `unavailable`.
   */
  draftAbout(id: string): Promise<string>
  /** Route 167: reads its tools from the server now and stores them; then the tools are read again. `listed`: how many it lists. */
  check(id: string): Promise<ConnectionCheckResult>
  /** Route 165: where the browser goes to sign in. */
  startSignIn(id: string): Promise<ConnectionSignInStart>
  /** Route 166: a key, or a registered app's id and secret. Write-only. */
  giveCredential(id: string, input: ConnectionCredentialInput): Promise<void>
  /**
   * Route 168: the stored tool snapshot, exactly as the model reads it. `stored`: as it is stored, at once, with `stale`
   * saying whether a read without it would bring a newer one. `brief`: without each tool's input schema (`tool` reads it).
   */
  tools(id: string, view?: ConnectionToolsView): Promise<ConnectionToolsAnswer>
  /** Route 168 for one tool, whole (its input schema too), from the stored snapshot. Null: the connection no longer holds it. */
  tool(id: string, name: string): Promise<ConnectionTool | null>
  /** Route 169: confirms each tool as a read, a write or off. A stale generation or revision is `conflict`. */
  confirmTools(id: string, input: ConfirmToolsInput): Promise<ConfirmToolsResult>
  /** Route 164: whether another tool's data may go to it (the leak guard's trust), at the revision read. A stale one is `conflict`. */
  setTrusted(id: string, input: ConnectionTrustedInput): Promise<ConnectionTrustedResult>
  /**
   * Route 171: removes the connection in any state (an unfinished one too), then the tools are read again. `revoked: false`: a
   * sign-in it held wasn't revoked at the tool. A refusal is told once (and one already gone reads the tools again).
   */
  remove(id: string): Promise<{ revoked: boolean }>
  /** Loads the connections client chunk ahead of the first call so opening a tool page or Connect doesn't wait on it. */
  warm?(): Promise<void>
}

/**
 * Inhouse in Slack, for Tools > Slack (routes 182 to 187). Plain calls: a refusal rejects with an `AgentError` and sends
 * no notice; the page says it.
 */
export interface SlackClient {
  /** Route 182: whether it's on, its channels, and this person's own link. */
  read(): Promise<SlackTeammate>
  /** Route 184: one page of the workspace's public channels. Admins only. */
  channels(cursor?: string): Promise<TeammateChannelChoices>
  /**
   * Route 183: an Admin's whole choice, at the `rev` they saw. Rejects with `conflict`: with a reason for a channel Slack
   * won't let it work in, or with the settings as they are now in `current` for a stale `ifRev`.
   */
  save(input: PutSlackTeammate): Promise<SlackTeammate>
  /** Route 185: Slack's sign-in page, to send the browser to; null once linked with no page to open (the demo). */
  link(): Promise<string | null>
  /** Route 187: takes this person's own link away. */
  unlink(): Promise<SlackTeammate>
}

export const STAGES: Stage[] = ['Watch', 'Act', 'Run']
export const SCENARIOS: Scenario[] = [
  'Normal', 'First day', 'Setup hidden', 'Quiet day', 'Check failed', 'Busy morning', 'Partly checked', 'Checking now', 'All handled', 'Store disconnected', "Couldn't load",
  'First check due', 'Shopify only', 'Tools unreadable', 'Loading', 'Tool disconnected', 'Cap reached',
]
/** Day one, with the setup list shown or hidden (the person's own choice, which the Setup hidden scenario starts with). */
export const isFirstDayScenario = (sc: Scenario): boolean => sc === 'First day' || sc === 'Setup hidden'
/** The scenarios where the agent has read nothing yet: day one, a store whose first check hasn't run, and loading. */
export const isNoData = (sc: Scenario): boolean => isFirstDayScenario(sc) || sc === 'First check due' || sc === 'Loading'
export type LinkState = 'live' | 'held' | 'reload'

/** One message into a chat. `clientTurnKey` (8 to 64 of A-Z a-z 0-9 _ -) is kept by the caller for retries of this send. */
export interface ChatSendInput {
  clientTurnKey: string
  text: string
  quote?: string
  priority?: SendPriority
  /** The picker's model id (`fable`, `opus`, ...). */
  model: string
  replacesRun?: string
  /** A turn of the question this one replaces: its cards still waiting are withdrawn. */
  replacesTurn?: string
  attachments?: AttachmentRef[]
  /** The tools connected by address (`mcp:<slug>`) switched off for this message: its turn neither lists nor calls them. */
  connectionsOff?: string[]
}

export const stageIndex = (s: Stage): StageIndex => STAGES.indexOf(s) as StageIndex

/** A model as the Composer gets it: the team's chosen effort, and whether the team can use it. */
export interface ThinkingMode extends ModelMode { on: boolean }

/** What a write rejects with. The change was taken back, and a notice told the person, so a caller needn't await it. */
export class AgentError extends Error {
  readonly code: AgentErrorCode
  /** Why, when the code alone doesn't say (not invited, the last Admin). */
  readonly reason?: ErrorReason
  /** The refusal in the server's own words, where the reason's words need a value. */
  readonly detail?: string
  /** On a stale `ifRev`, the current record or null if it is gone. */
  readonly current?: Record<string, unknown> | null
  constructor(code: AgentErrorCode, message: string, extra: { reason?: ErrorReason; detail?: string; current?: Record<string, unknown> | null } = {}) {
    super(message); this.name = 'AgentError'; this.code = code
    if (extra.reason !== undefined) this.reason = extra.reason
    if (extra.detail !== undefined) this.detail = extra.detail
    if (extra.current !== undefined) this.current = extra.current
  }
}

/**
 * The agent, as the app talks to it. Reads used by React are synchronous snapshots (`getSnapshot`, `read`, `listFiles`,
 * `listNotifications`, `getTrace`). Every method that changes state applies the change to the snapshot at once
 * (optimistic) and returns a Promise that resolves once it's saved; on failure it takes the change back, rejects with an
 * `AgentError` and also sends a notice (`save.failed` when the browser couldn't save it, else `error`), so a caller that
 * doesn't await still tells the person.
 */
export interface AgentClient {
  // state
  getSnapshot(): AgentState
  /** Synchronous, stable between changes (React reads it with useSyncExternalStore). Follows the demo scenario. */
  read(): AgentData
  subscribe(listener: () => void): () => void
  onNotice(listener: (n: AgentNotice) => void): () => void
  /** Every chat id the agent has, whatever the demo scenario shows (`read().chat.chats` follows the scenario): the sample
   *  chats and the ones made with `createChat`. The app checks saved chat additions against it. */
  allChatIds(): string[]

  // approvals
  /** Approves a draft: a post goes out at once (no hold since 2026-12-11), a reversible draft is done. */
  approve(id: string): Promise<ApproveResult>
  editDraft(id: string, body: string): Promise<void>

  // Run: undo what Inhouse agent handled by itself
  /** Resolves to the toast text. */
  undoHandled(id: string): Promise<string>
  redoHandled(id: string): Promise<void>

  // chat
  /** The client makes the chat's id, so the chat shows at once, and tells the agent here. A failed save takes the chat back (a notice tells the person). Saying it twice is fine (idempotent for its owner). */
  createChat(chat: CreateChatInput): Promise<void>
  /**
   * A new chat's page is open with this id (not yet made) and the composer's model: the agent may start its session
   * ahead. Words of the person's never travel. True when it went; false when it couldn't (no open socket). Absent in the demo.
   */
  prepareChat?(chatId: string, model: string): boolean
  /** One page of the person's chats, newest first (`deleted` lists the deleted ones; the first live page may carry older `pinned` ones apart). Each answer carries the `rev` the writes below send as `ifRev`. */
  listChats(opts?: { cursor?: string; limit?: number; deleted?: boolean }): Promise<ChatList>
  /** A chat's history, newest first from `cursor`, and `runs`: the live run and any ended run whose turns aren't all stored yet (attach to each, from 0). Rejects with not found for a chat the person doesn't have. */
  getChat(id: string, cursor?: string): Promise<ChatPage>
  /** A message into the chat: a new run, or a queued turn of its live run (`position` says which). Never waits for the answer. The same `clientTurnKey` with the same text answers the same turn, so a retry never asks twice;
   *  the same key with other text rejects with a conflict (key reused). Other refusals: forbidden (paused, model off, removed), unavailable (draining), conflict (session damaged, waiting for an answer), rate limited (queue full) and invalid. */
  send(chatId: string, input: ChatSendInput): Promise<SendTurnResult>
  /** Ends that turn and keeps the session, so what waits goes next. A turn still waiting is cancelled. Rejects with a conflict (the turn ended) for one that already ended. */
  interrupt(turnId: string): Promise<void>
  /** The hard stop of that turn only: the run's other queued turns carry on. A turn still waiting is cancelled. A conflict (the turn ended) once it ended. */
  stop(turnId: string): Promise<void>
  /** The runs the person can attach to now. */
  activeRuns(): Promise<ActiveRun[]>
  /**
   * Follows a run: `onFrame` gets every event after `fromSeq` (default 0) in order, each exactly once, whatever the
   * connection does underneath (dropped frames, a replay after a reconnect, a stale tab). Returns the detach. A run the agent
   * refuses (not the person's, or unknown) calls `onRefused` with the code, and no frame comes. `onLive` gets the run's
   * live frames as they come (the words as the model writes them, its state): unordered against nothing, never replayed.
   */
  attach(runId: string, onFrame: (f: RunFrame) => void, fromSeq?: number, onRefused?: (code: AgentErrorCode) => void, onLive?: (frames: LiveFrame[]) => void): () => void
  /** The chat socket's state: `live`, `held` (the server restarts: reconnecting), or `reload` (this build can't read the server's frames). */
  link(): LinkState
  onLink(listener: (state: LinkState) => void): () => void
  /**
   * The page can't reach Inhouse and has said so for a moment (http/reach.ts); `subscribe` tells of a change. When it can
   * again, `live` reads what was missed. In the demo only its own switch turns it on.
   */
  offline(): boolean
  /**
   * Live updates: keeps the chat socket open while someone is signed in, whether or not a run is followed. A `changed`
   * notice reads its lists again (one read at a time per list); `run.started` goes to `on.runStarted`; after a reconnect
   * every list is read again and `on.caughtUp` runs. Returns the stop. The demo has no socket: nothing happens.
   */
  live(on: LiveHandlers): () => void
  /** The window got focus or the tab was shown: every list is read again, at most once per 30 seconds, then `caughtUp`. Nothing in the demo. */
  catchUp(): void
  /** A live notice said Approvals' cards and questions changed (they have no snapshot here): the screens showing them read again. The demo never calls it. */
  onApprovalsChanged(listener: () => void): () => void
  /**
   * One of `lists` went stale (a live notice named it, or a catch-up after a gap): a page that keeps its own copy reads
   * again. Called once per notice, however many of its lists were named. Returns the stop. `chats`: the chats of this
   * person's the notice concerns (an `approvals` notice for one chat's card), absent when it names none: every chat they
   * hold may be stale (a notice from an older server, a catch-up after a gap).
   */
  onChanged(lists: readonly LiveRead[], listener: (chats?: readonly string[]) => void): () => void
  /** `id` is a run id, a turn id, or a `trace` on a message, problem or activity line. Null when the steps aren't available. */
  getTrace(id: string): Promise<Trace | null>
  /** The owner's recovery for a chat whose session is damaged: the history stays, the next message starts the session fresh. */
  resetSession(chatId: string): Promise<void>

  // Pause and resume
  /** Resolves to when it was paused. */
  pause(): Promise<Instant>
  resume(): Promise<void>

  // plain reads and writes
  setToggle(key: string, on: boolean): Promise<void>
  /** A skill's page is open: fetches its instructions (`body` in `read().skills`) if they aren't in yet. `read()` changes when
   *  they arrive; it resolves then, or at once when there's nothing to fetch. */
  loadSkill(name: string): Promise<void>
  /**
   * Deletes one of the brand's own skills (`mine`) by name, at the rev last read. Its maker or an
   * admin may (`canChange`); anyone else, or one of Inhouse's built-in skills, is refused. Gone from `read().skills` at
   * once, and back if the server refuses.
   */
  deleteSkill(name: string): Promise<void>
  /**
   * Route 87: shares one of the brand's own skills with the team (`team`, "Whole team") or takes it back
   * (`private`, "Only <maker>"), at the rev of the version the page read. Its maker or an admin may. Shown at once, and
   * back as the server has it on a refusal (`conflict` for a stale rev, `forbidden` for a team skill
   * whose maker has left). `reviewed`: the skill's id and rev as the person saw them when they chose (the sharing question's):
   * refused with `conflict` when the skill has moved since, so a version they didn't look at is never shared.
   */
  setSkillSharing(name: string, visibility: BrandSkillVisibility, reviewed?: { id: string; rev: number }): Promise<void>
  setToolPaused(key: string, paused: boolean): Promise<void>
  /** An Admin connects (or reconnects) a tool: resolves to the address the page navigates to, to sign in at the tool. */
  connectTool(key: string): Promise<{ authorizeUrl: string }>
  /** Whether `connectTool` can sign in a built-in tool. The real client can't: that login is the deployment's own setup, so no screen offers it. */
  signsInBuiltIns(): boolean
  /** An Admin disconnects an OAuth tool. `revoked: false`: its access wasn't removed at the tool, so they remove the app there too. */
  disconnectTool(key: string): Promise<{ revoked: boolean }>
  forgetMemory(key: string, forgotten: boolean): Promise<void>
  /**
   * What waits on the team's facts, newest first: a new one, new words for one that counts, or a request to retire one. Read when the Team memory page opens, for someone with
   * `me().can.approveMemory` (an Admin); anyone else is refused.
   */
  waitingMemory(): Promise<WaitingMemory[]>
  /**
   * Approves (`true`) or rejects what waits on a team fact, at the `rev` its line was drawn with. Approved, a new
   * fact joins the team's memory, a change takes its place there and a retired one leaves it; rejected, only what waited goes. A stale rev rejects with `conflict` carrying the fact as it is now (read the list
   * again). A conflict showing this same decision already landed (an earlier send's answer was lost) resolves as done.
   */
  reviewMemory(key: string, rev: number, approved: boolean): Promise<void>
  /**
   * How the proposal a team fact held at `rev` stands (its card in the chat that made it). `now`, for someone with
   * `me().can.approveMemory` only: what waits there now, which `reviewMemory` may then decide.
   */
  memoryProposal(key: string, rev: number): Promise<ProposalStanding>
  /**
   * The same answer with no wait, where the client holds it (the demo): the card's first draw then has its final height,
   * so a thread that has scrolled to its end doesn't move again. Absent or undefined: `memoryProposal` says.
   */
  memoryStandingNow?(key: string, rev: number): ProposalStanding | undefined
  /** A settings dropdown or text field. Null puts it back to the default. Rejects with `invalid` for a key or value the settings registry (shared/contract/settings.ts) refuses. */
  setSetting(key: string, value: string | null): Promise<void>
  /** A member's photo as a data URL. Null removes it, so initials show; Reset demo brings the sample photo back. */
  setPhoto(memberId: string, dataUrl: string | null): Promise<void>
  /** The brand's logo as a data URL (an Admin's to change). Null removes it, so its letter shows. */
  setBrandLogo(dataUrl: string | null): Promise<void>
  /** The bell's notifications, newest first. Stable between changes. */
  listNotifications(): AgentNotification[]
  /** Bell notifications read: the one opened, or every listed one for Mark all as read. */
  markNoticesRead(ids: string[]): Promise<void>

  // library
  /** The Library's page is on screen until the returned function runs: only then is `listFiles` read, and kept fresh. The demo's files are always there. */
  showLibrary(): () => void
  /** Resolves when the read this visit to the Library makes is in (or failed): one per `showLibrary`, however late its page asks. */
  libraryVisit(): Promise<void>
  /** Every file in the Library that wasn't deleted, newest first, as last read (`showLibrary`). Stable between changes. Follows the demo scenario. */
  listFiles(): LibraryFile[]
  /**
   * The deleted files, newest first, as last read (`loadDeletedFiles`) plus what this client deleted since. Stable between
   * changes. The demo has its sample files it deleted.
   */
  listDeletedFiles(): LibraryFile[]
  /** Reads the deleted files (route 62, `deleted=1`), each with the revision a restore sends. Rejects with the read's `AgentError`. */
  loadDeletedFiles(): Promise<void>
  deleteFiles(ids: string[]): Promise<void>
  /** Brings deleted files back: an Undo, or any file `listDeletedFiles` lists, whoever deleted it. Ids it doesn't list are skipped. */
  restoreFiles(ids: string[]): Promise<void>
  /** Adds files to the Library and answers them. Rejects with an `AgentError` (the demo: `unavailable`, with a notice, since nothing is kept). */
  uploadFiles(files: File[]): Promise<LibraryFile[]>
  /** Where a Library file downloads from, or null where it can't (the demo, but for the files its answers save). */
  fileDownloadUrl(id: string): string | null
  /**
   * Where a picture or video an answer saved shows from in its own task (route 41), or null where it can't. The Library's
   * address answers only for a file's newest version; this one still has the version an earlier answer saved.
   */
  taskFileUrl(id: string): string | null
  /**
   * Where an HTML page or an SVG picture shows from (route 172: the page for the sandboxed frame, the picture for an
   * `<img>`), or null where it can't (the demo, but for the files its answers save).
   */
  filePreviewUrl(id: string): string | null

  /** Take a problem off Today and Approvals for a reason, stamped with the time. Null brings it back (Undo). Approving it clears it too. `why`: what the person said of a dismissal; `ruleId`: the rule they made with it, which bringing the card back removes. */
  setAside(id: string, reason: SetAsideReason | null, asked?: boolean, why?: string, ruleId?: string): Promise<void>
  /**
   * Starts the fix for a Today card's problem on a model (its picker id), or finds this person's own already running;
   * resolves to its task. No notice: the card says a refusal. `conflict`: a teammate was first, and their fix is on the
   * card (`todayFixes.open`). Not found: the card isn't Today's any more.
   */
  startFix(cardId: string, model: string): Promise<{ taskId: string }>
  /** Run a routine now, outside its schedule. `id` is the routine's own `id`. */
  runRoutine(id: string): Promise<RoutineRun>
  /** Results for one month (`2026-12`) or one week (`week-<its Monday>`): what was found, approved, done and held. */
  results(period: string): Promise<ResultsAnswer>
  /** A routine's own recent runs, newest first (at most `ROUTINE_RUNS_MAX`). Rejects (not found) for a routine it doesn't have. */
  routineRunHistory(id: string): Promise<RoutineRunHistory>
  /**
   * One run's chat (a line's `chatId`), newest first from `cursor`: read-only, the team's to read. Rejects (not found) for
   * a chat that isn't a started run of that routine.
   */
  routineRunChat(id: string, chatId: string, cursor?: string): Promise<RoutineRunChat>
  deleteRoutine(id: string): Promise<void>
  /** Undo a routine delete. */
  restoreRoutine(id: string): Promise<void>
  /** Removes a deleted routine for good: it can't be restored, and its past runs stay. Rejects (not found) for one that isn't deleted, and for a built-in check (forbidden). */
  purgeRoutine(id: string): Promise<void>
  // ---------- managing chats ----------
  // Chats are keyed by id: the agent's chats in `AgentData.chat.chats` and chats a person started. The UI's chat list
  // applies `AgentState.chatTitles`, hides `chatDeleted` and lists `chatPinned` first.
  /** A person's title for a chat, trimmed and cut to CHAT_TITLE_MAX. Null puts the chat's own title back. Sends the chat's last `rev` as `ifRev`: a stale one rejects with `conflict` and the list shows the chat as it is now. */
  renameChat(id: string, title: string | null): Promise<void>
  pinChat(id: string, pinned: boolean): Promise<void>
  /** Soft delete of 1 to 50 chats (more rejects with `invalid`): they leave every list until `restoreChats`. The agent
   *  cancels their queued turns and stops their live one (each ends with a turn.cancelled event). All must be the person's own, else not found and nothing changes. */
  deleteChats(ids: string[]): Promise<void>
  /** Undo a delete (1 to 50). */
  restoreChats(ids: string[]): Promise<void>
  /**
   * The person opened the chat now: the server keeps the time (`ChatThread.openedAt`, on every device), so an answer that
   * ended before it is read. One call per open, never per render. Not found for a chat that isn't theirs. Nothing is sent
   * for a chat made here whose save hasn't answered: that save marks it opened.
   */
  openedChat(id: string): Promise<void>

  // ---------- Who is signed in, the team, paging and retry ----------
  // Every write to a record sends the record's last `rev` as `ifRev`. A stale one rejects with `conflict` and `current`; the
  // snapshot already holds the current value, so the UI says "Someone changed this. It's now X."
  /** Who is signed in and what they may do. Null while loading. A synchronous snapshot, stable between changes. */
  me(): Me | null
  /** Rejects with `conflict` (reason: already a member) for an email that is already on the team, `forbidden` for a person who can't invite.
   *  `quiet`: a refusal sends no notice, as the caller tells the person itself. */
  inviteMember(input: InviteInput, opts?: { quiet?: boolean }): Promise<void>
  /** Rejects with `conflict` (reason: the last Admin) when it would leave no Admin. */
  setMemberRole(id: string, role: MemberRole): Promise<void>
  /** Rejects with `conflict` (reason: the last Admin) for the last Admin. */
  removeMember(id: string): Promise<void>
  /**
   * The next page of a list. Does nothing when `read().more` says there is none; a call while that page is on its way waits
   * for it. A page of chats that fails sends no notice: the screen that asked says so where the tasks would be.
   */
  loadMore(list: 'audit' | 'members' | 'chats' | 'activity'): Promise<void>
  /** Reads a resource again after its read failed (`read().resources[resource].status` is `error`). */
  retry(resource: ResourceKey): Promise<void>
  /** Reads an earlier month's usage (one of `read().usage.months`) into `read().usageMonths`; at once when it's there, joining a read already on its way. Rejects with the read's `AgentError`, no notice. The demo holds every month. */
  loadUsageMonth(month: string): Promise<void>
  /** Reads the Memory pages' lines again, without the page showing as loading: a fact the agent saved since the last read shows. One read at a time (an open while one runs joins it). Nothing to read in the demo. */
  refreshMemory(): Promise<void>
  /** Reads a list the agent's work fills again, without the page showing as loading: what it made since the last read shows. One read at a time per list; nothing before the list's first read is in. Nothing to read in the demo. */
  refresh(list: RefreshList): Promise<void>
  /** Where the audit log downloads from, or null when the client builds the file itself (the demo, with shared/csv.ts). */
  auditExportUrl(): string | null
  /** Where Data and access's "Export everything" downloads from (route 95), or null when the client builds the file itself (the demo's invented sample). */
  dataExportUrl(): string | null
  /** Route 96: resolves when Export everything (route 95) would start now; rejects with an `AgentError` (a conflict for a brand too big for one download, a refusal, storage down). Nothing is checked in the demo, which builds its sample itself. */
  checkDataExport(): Promise<void>
  /**
   * Route 41: one chat file's bytes, and the name the server gave it (null when it gave none); with `preview`, route 174:
   * a saved deck's PDF preview instead; with `library`, route 64: a Library file. Rejects with an `AgentError`. The demo
   * serves a sample file.
   */
  downloadFile(fileId: string, o?: { preview?: boolean; library?: boolean }): Promise<{ blob: Blob; name: string | null }>
  /** Whether this client keeps attachments on the server (the real one). The demo doesn't: its files stay in the composer and the send names them by a made-up id. */
  uploadsFiles(): boolean
  /** Route 39: keeps `file` in the chat (which must exist) and answers its id. Rejects with an `AgentError` (a refusal has its `reason`) or `UploadCancelled` when `signal` aborts. */
  uploadFile(chatId: string, file: File, signal?: AbortSignal): Promise<{ fileId: string; name: string }>
  /** What the composer's mic talks to. It and the engine load on the first press; the demo's is scripted. */
  dictation(): Promise<DictationEngine>
  /** Closes the chat socket. Sign out calls it first, so nothing is followed while the sign-in ends (a no-op where there is no socket). */
  disconnect(): void
  /** Where signing out goes (`/cdn-cgi/access/logout` in the product), or null where there is no sign-in (the demo). */
  signOutUrl(): string | null

  // ---------- The Slack channels listed for notices (Settings, Notifications) ----------
  /** The listed channels, the alerts mark and the list's `rev`. */
  listNotifyChannels(): Promise<NotifyChannelList>
  /** One page of the public Slack channels the connected account can list; a shared or non-member one comes `disabled`. Rejects with `unavailable` (its reason says Slack isn't connected) while Slack is paused, needs a reconnect or isn't connected. Admins only. */
  availableNotifyChannels(cursor?: string): Promise<AvailableChannels>
  /** Saves the whole list. Rejects with `conflict` and a reason (REASON's notice channel list in shared/contract/error-codes.ts) for a channel Slack refuses, or with the current list as `current` for a stale `ifRev`. */
  saveNotifyChannels(input: PutNotifyChannels): Promise<NotifyChannelList>

  // ---------- The agent's actions, the permissions and the questions ----------
  // Plain calls: none changes the snapshot or sends a notice. Each resolves with the server's answer or rejects with an
  // `AgentError`, and the card that asked says what happened. A 401, or a 403 for someone who left the team, puts the
  // client in the signed-out state as any read does. The demo's actions, permissions and questions are its
  // sample ones (mock-actions.ts).
  /** Route 120: the cards this person may see, newest first, narrowed to some states or one chat. */
  actions(filter?: ActionFilter): Promise<ActionCard[]>
  /** Route 121: one card. Rejects with not found for one this person may not see. */
  action(id: string): Promise<ActionCard>
  /**
   * Route 122: answers a waiting card at the rev it was read at: `once` and `always` an ask card, `approve` an exact one,
   * `deny` either. Resolves to the card after the answer. A stale rev, or a card another answer moved first, rejects with
   * `conflict` and the card as it is now in `current`; one this person may not answer with `forbidden`. A batch's answer
   * carries `covers`, the items and totals the card showed, a whole fix's how many steps; a single card's never does. Items after `upTo`
   * (added while it was open) move to a new card. `from`: where it was answered; an approval from the card in its chat
   * holds 5 s, any other 10 s (server/outbox/timing.ts). `changeNote` goes with `deny` only, already clean
   * (shared/question-answers.ts `ownWords`): nothing goes out, and the agent drafts it again as a new card.
   */
  answerAction(id: string, ifRev: number, choice: ActionChoice, covers?: AnswerCovers, changeNote?: string): Promise<ActionCard>
  /**
   * Route 124: says whether a "Needs a check" action went out (`sent`) or not (`failed`). The approver or an admin only. A
   * batch's unclear items are settled one at a time: `item` is its position; a single card's takes none. A whole fix's step is settled on its own id and rev,
   * and the answer is the whole fix's card.
   */
  resolveAction(id: string, ifRev: number, outcome: ActionResolution, item?: number): Promise<ActionCard>
  /**
   * Route 126: the asker takes back their own waiting single card (`can.withdraw`, an admins card they
   * can't answer). A card no longer waiting: `conflict` with the card as it is now.
   */
  withdrawAction(id: string, ifRev: number): Promise<ActionCard>
  /**
   * Route 127: stops what hasn't gone out yet of a bulk change going out (`can.stopRest`): the card's `id` and `ifRev`, or on
   * a whole fix those of its step (`canStop`). What went out stays. Nothing left to stop: `conflict` with the card as it is now.
   */
  stopAction(id: string, ifRev: number): Promise<ActionCard>
  /** Route 125: one page of a batch's items after position `after` (0 for the first). A single card has none (not found). */
  actionItems(id: string, after: number): Promise<ActionItemsPage>
  /**
   * Called with each `action.updated` the runs this client follows carry (an action of a followed chat changed): the card
   * reads it again. Returns the unsubscribe. The demo never calls it.
   */
  onActionUpdated(listener: (u: { actionId: string; rev: number }) => void): () => void
  /** Route 110: what the agent may do without asking: this person's permissions and, for an admin, everyone's. Newest first. */
  permissions(): Promise<Permission[]>
  /** Route 111: stops one permission, at the rev it was read at. Resolves to the list after it. A stale rev: `conflict` with the permission as it is now. */
  removePermission(id: string, ifRev: number): Promise<Permission[]>
  /**
   * Called with each `question.updated` the runs this client follows carry (a question of a followed chat was asked,
   * answered, expired or withdrawn): its card reads again. Returns the unsubscribe. The demo never calls it.
   */
  onQuestionUpdated(listener: (u: { questionId: string; state: Question['state'] }) => void): () => void
  /** Route 140: the open questions asked of this person, oldest first. */
  questions(): Promise<Question[]>
  /**
   * Route 140 with `?settled=`: one question asked of this person once it is no longer open (answered, expired or
   * withdrawn), or null (still open, someone else's, or gone). A chat's card reads it after a reload to say how it ended.
   */
  settledQuestion(id: string): Promise<Question | null>
  /**
   * Route 141: answers a question with one of its options, exactly (a string), or with the person's own words (`text`,
   * cleaned with `ownWords` first; never on a connect card). Resolves to the answered question. Answered by someone
   * else, expired or withdrawn: `conflict` with the question as it is now; `unavailable` when the answer is kept but the
   * waiting turn couldn't be reached (the same answer again goes on).
   */
  answerQuestion(id: string, answer: QuestionReply): Promise<Question>

  // ---------- What each action may do ----------
  // Plain calls like the ones above. Admins read and change them; a member is refused both (`forbidden`).
  /** Route 150: every write operation with its limits. Admins only (a member gets `forbidden`). */
  ceiling(): Promise<CeilingList>
  /**
   * Route 151: sets one operation's whole row at the `rev` it was read at (null for one with no row yet). Admins only
   * (`allow: ['admin']`; a member gets `forbidden`). Resolves to the row after it. A stale rev: `conflict` with the row as it
   * is now in `current`.
   */
  setCeiling(operation: string, input: UpdateCeilingInput): Promise<CeilingRow>
  /**
   * Route 152: what the agent does in Shopify: its reads (always on) and its writes with their state and limits, for the
   * tool's page. A member reads it too, with `can.edit` false; switching a write is route 151, an Admin's.
   */
  shopifyTools(): Promise<ToolList>

  // ---------- Long jobs ----------
  // Plain calls like the ones above. The demo has no jobs: `job` answers null and `cancelJob` is refused (not found).
  /** Route 100: the chat's newest job, or null when it has none, so a reload shows it with no live turn. */
  job(chatId: string): Promise<Job | null>
  /** Route 101: the chat owner's Cancel. Resolves to the job after it (one that had already ended, as it is). */
  cancelJob(jobId: string): Promise<Job>

  // ---------- Connecting a tool by address ----------
  /** The team's rules for the store check (routes 191 to 193). */
  readonly checkRules: CheckRulesClient
  /** The Admins' connect-by-address calls (routes 160 to 169). */
  readonly connections: ConnectionsClient

  // ---------- Inhouse in Slack ----------
  readonly slack: SlackClient
}

/** The longest chat title a person can set. Longer titles are cut. */
export const CHAT_TITLE_MAX = 80
/** The longest a chat's title may be (`ChatTitleSchema`'s most): a first question up to this long is its chat's title whole. */
export const CHAT_TITLE_LONGEST = 200
