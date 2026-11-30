// Domain types for the Inhouse app. The mock agent and (later) the real
// agent client both implement AgentClient, so swapping touches one module.
// Every value and event AgentClient returns is a zod schema in shared/contract; the types here are inferred from those
// schemas, so each is defined once. What stays here: the client interface, its inputs, the error class and constants.
import type { Stage, StageIndex, Scenario, AgentErrorCode, Instant } from '../../shared/contract/common'
import type { RoutineRun } from '../../shared/contract/routine'
import type { RoutineRunHistory } from '../../shared/contract/routines'
import type { Trace } from '../../shared/contract/trace'
import type { ModelMode } from '../../shared/contract/model'
import type { LibraryFile } from '../../shared/contract/library'
import type { ApproveResult, TeamRequest, SetAsideReason, AgentState } from '../../shared/contract/state'
import type { AgentNotice, AgentNotification } from '../../shared/contract/notice'
import type { AgentData } from '../../shared/contract/data'
import type { WaitingMemory } from '../../shared/contract/memory-approvals'
import type { ErrorReason, ResourceKey } from '../../shared/contract/common'
import type { Me } from '../../shared/contract/me'
import type { AvailableChannels, NotifyChannelList, PutNotifyChannels } from '../../shared/contract/notify-slack'
import type { InviteInput, MemberRole } from '../../shared/contract/members'
import type { CreateChatInput, SendPriority } from '../../shared/contract/requests'
import type { ActiveRun, SendTurnResult } from '../../shared/contract/runs'
import type { ChatList, ChatPage } from '../../shared/contract/chats'
import type { AttachmentRef } from '../../shared/contract/attachments'
import type { RunFrame } from '../../shared/contract/run-event'
import type { ActionAnswerTotals, ActionCard, ActionChoice, ActionFilter, ActionItemsPage, ActionResolution } from '../../shared/contract/actions'
import type { ProactiveSlackChannels, ProactiveState, ProactiveUpdate, PutProactiveSlackChannels } from '../../shared/contract/proactive'
import type { AcceptWatchBody, UpdateWatchBody, WatchCheck, WatchlistAnswer } from '../../shared/contract/watchlist'
import type { Permission } from '../../shared/contract/permissions'
import type { CeilingList, CeilingRow, UpdateCeilingInput } from '../../shared/contract/ceiling'
import type { Question } from '../../shared/contract/questions'
import type { Job } from '../../shared/contract/jobs'
import type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCredentialInput, ConnectionDetail, ConnectionSignInStart, ConnectionToolsAnswer, DetectAnswer, PrepareConnectionInput,
} from '../../shared/contract/connections'

export type { Stage, StageIndex, Scenario, Effort, AgentErrorCode, ErrorReason, ResourceKey, ResourceStatus, Instant, Money, ClockTime, Prose } from '../../shared/contract/common'
export type { AgentMeta } from '../../shared/contract/meta'
/** The lists the agent's work fills, which `refresh` reads again (the resource each shows by). */
export type RefreshList = Extract<ResourceKey, 'library' | 'problems' | 'activity' | 'notifications' | 'requests' | 'skills'>
export type { ProblemSource, ProblemFact, Draft, DraftItem, Problem } from '../../shared/contract/problem'
export type { AvailableChannel, AvailableChannels, NotifyChannel, NotifyChannelList, PutNotifyChannels } from '../../shared/contract/notify-slack'
export type { ToolDetail, CatalogTool, ToolChannel, ToolSetup, ToolsData } from '../../shared/contract/tools'
export type { RoutineDef, RoutineRun } from '../../shared/contract/routine'
export type { RoutineHistoryRun, RoutineRunHistory, RoutineRunOutcome } from '../../shared/contract/routines'
export type { SkillDef, SkillSuggestion } from '../../shared/contract/skill'
export type { TraceStepKind, TraceStep, Trace } from '../../shared/contract/trace'
export type { ModelMode } from '../../shared/contract/model'
export type { MemoryLine, MemoryData } from '../../shared/contract/memory'
export type { WaitingMemory } from '../../shared/contract/memory-approvals'
export type { UsageRow, UsageData } from '../../shared/contract/usage'
export type { PeopleData, ApprovalRule, Approver } from '../../shared/contract/people'
export type { MemberRecord, MemberRole, MemberId, InviteInput } from '../../shared/contract/members'
export type { Me, Role, Can, CanKey } from '../../shared/contract/me'
export type { SupportGrant, GrantHours } from '../../shared/contract/grants'
export type { CreateChatInput, DemoContext, SendPriority } from '../../shared/contract/requests'
export type { ChatEvent, ActiveRun, SendTurnResult, TurnFailure, PauseState } from '../../shared/contract/runs'
export type { ChatSummary, ChatList, ChatPage, StoredMessage } from '../../shared/contract/chats'
export type { AttachmentRef } from '../../shared/contract/attachments'
export type { ActivityLine } from '../../shared/contract/activity'
export type { AuditEntry, AuditLine } from '../../shared/contract/audit'
export type { Attachment, TablePart, RoutineCard, SkillCard, MessagePart, ChatMessage, SeedTurn, ChatThread, ChatData } from '../../shared/contract/chat'
export type { RunEvent, RunFrame } from '../../shared/contract/run-event'
export type { LibraryKind, LibraryPlace, DocPreview, LibraryLink, LibraryFile } from '../../shared/contract/library'
export type { ApprovalRecord, ApproveResult, TeamRequest, StampRecord, SetAsideReason, SetAsideRecord, AgentState } from '../../shared/contract/state'
export type { AgentNotice, NoticePage, AgentNotification } from '../../shared/contract/notice'
export type { AgentData } from '../../shared/contract/data'
export type { ActionCard, ActionChoice, ActionFilter, ActionItem, ActionItemsPage, ActionKind, ActionResolution, ActionState } from '../../shared/contract/actions'
export type { ProactiveSlackChannel, ProactiveSlackChannels, ProactiveState, ProactiveUpdate, PutProactiveSlackChannels } from '../../shared/contract/proactive'
export type { AcceptWatchBody, UpdateWatchBody, WatchCheck, WatchlistAnswer } from '../../shared/contract/watchlist'

/**
 * Stage 1 M3 (N22, N33): what a batch's answer covers: items 1 to `upTo` and their totals, exactly as the card that was
 * answered showed them. The server refuses it (a conflict: its totals changed) when they no longer match.
 */
export interface BatchCovers { upTo: number; totals: ActionAnswerTotals }
export type { Guardrail, Permission, PermissionHolder } from '../../shared/contract/permissions'
export type { CeilingList, CeilingMeasure, CeilingRow, CeilingValues, UpdateCeilingInput } from '../../shared/contract/ceiling'
export type { Question } from '../../shared/contract/questions'
export type { Job, JobOutcome, JobProgress, JobState } from '../../shared/contract/jobs'
export type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCredentialInput, ConnectionDestinations, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer,
  DetectAnswer, PrepareConnectionInput,
} from '../../shared/contract/connections'

/**
 * Stage 1 M4-U1 (N35 to N43): connecting a tool by address, for the Inhouse team's screens (routes 160 to 169). Plain calls: a
 * refusal rejects with an `AgentError` (its reason one of the fixed plain reasons, or the switch being off, or a route not built yet) and
 * sends no notice; the screen says it in its own sentence. Nothing here returns a credential: `giveCredential` resolves with
 * nothing. The demo refuses every one (D3: it shows only what a brand's people see).
 */
export interface ConnectionsClient {
  /** Route 160: asks an address what it needs, with no credential. */
  detect(url: string): Promise<DetectAnswer>
  /** Route 161: prepares the connection; it waits for its login, key or review as its state says. */
  prepare(input: PrepareConnectionInput): Promise<ConnectionDetail>
  /** Route 162: the connection as the hub says it stands now. */
  read(id: string): Promise<ConnectionDetail>
  /** Route 165: where the browser goes to sign in. */
  startSignIn(id: string): Promise<ConnectionSignInStart>
  /** Route 166: a key, or a registered app's id and secret. Write-only. */
  giveCredential(id: string, input: ConnectionCredentialInput): Promise<void>
  /** Route 168: the stored tool snapshot, exactly as the model reads it. */
  tools(id: string): Promise<ConnectionToolsAnswer>
  /** Route 169: confirms each tool as a read, a write or off. A stale generation or revision is `conflict`. */
  confirmTools(id: string, input: ConfirmToolsInput): Promise<ConfirmToolsResult>
}

/**
 * Stage 1 M5 (M5-A; N54, N64): Proactive mode's settings and the Slack channels background work may read (routes 180, 181, 189 and 190).
 * Plain calls like the connections': a refusal rejects with an `AgentError` (its reason says the build's switch is off, or that the route isn't built yet, or is a
 * plain one the handler gives) and sends no notice; the screen says it in its own sentence. Until M5-U1 fills them every one refuses.
 */
export interface ProactiveClient {
  /** Route 180: the settings and the pool, for every role. */
  read(): Promise<ProactiveState>
  /** Route 181: switches it, sets the budget, quiet hours or the brief's time, at the rev read. A stale rev: `conflict` with the state as it is now. */
  update(input: ProactiveUpdate): Promise<ProactiveState>
  /** Route 189: the public channels background work may read. Admins only. */
  slackChannels(): Promise<ProactiveSlackChannels>
  /** Route 190: saves the whole list at the rev read; each channel is checked at Slack. Admins only. */
  saveSlackChannels(input: PutProactiveSlackChannels): Promise<ProactiveSlackChannels>
}

/**
 * Stage 1 M5 (M5-A; N56): the watchlist (routes 183 to 187). Plain calls; each write resolves to the check after it, and a
 * stale rev is `conflict` with the check as it is now. Until M5-U2 fills them every one refuses.
 */
export interface WatchlistClient {
  /** Route 183: the checks; a script only for an Admin or the Inhouse team under a grant. */
  read(): Promise<WatchlistAnswer>
  /** Route 184: accepts a suggestion by its script's hash and the rev read; the Admin may set what N56 allows. Admins only. */
  accept(id: string, input: AcceptWatchBody): Promise<WatchCheck>
  /** Route 185: declines a suggestion. Admins only. */
  decline(id: string, ifRev: number): Promise<WatchCheck>
  /** Route 186: changes a check's name, how often, urgent, may act or on or off; never its script or tools. Admins only. */
  update(id: string, input: UpdateWatchBody): Promise<WatchCheck>
  /** Route 187: removes a check (soft) and ends its background permissions. Admins only. */
  remove(id: string, ifRev: number): Promise<WatchCheck>
}

export const STAGES: Stage[] = ['Watch', 'Act', 'Run']
export const SCENARIOS: Scenario[] = ['Normal', 'First day', 'Loading', 'Tool disconnected', 'Cap reached']
export type LinkState = 'live' | 'held' | 'reload' | 'grantEnded'

/** One message into a chat. `clientTurnKey` (8 to 64 of A-Z a-z 0-9 _ -) is kept by the caller for retries of this send. */
export interface ChatSendInput {
  clientTurnKey: string
  text: string
  quote?: string
  priority?: SendPriority
  /** The picker's model id (`fable`, `opus`, ...). */
  model: string
  replacesRun?: string
  attachments?: AttachmentRef[]
}

export const stageIndex = (s: Stage): StageIndex => STAGES.indexOf(s) as StageIndex

/** A model as the Composer gets it: the team's chosen effort, and whether the team can use it. */
export interface ThinkingMode extends ModelMode { on: boolean }

/** What a write rejects with. The change was taken back, and a notice told the person, so a caller needn't await it. */
export class AgentError extends Error {
  readonly code: AgentErrorCode
  /** Why, when the code alone doesn't say (not invited, the last Admin). */
  readonly reason?: ErrorReason
  /** On a stale `ifRev`, the current record or null if it is gone. */
  readonly current?: Record<string, unknown> | null
  constructor(code: AgentErrorCode, message: string, extra: { reason?: ErrorReason; current?: Record<string, unknown> | null } = {}) {
    super(message); this.name = 'AgentError'; this.code = code
    if (extra.reason !== undefined) this.reason = extra.reason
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
  /** Starts the 10 s hold, or finishes at once for reversible drafts. */
  approve(id: string): Promise<ApproveResult>
  /** Rejects with `conflict` once a held draft went out. */
  undo(id: string): Promise<void>
  editDraft(id: string, body: string): Promise<void>

  // Run: undo what Inhouse agent handled by itself
  /** Resolves to the toast text. */
  undoHandled(id: string): Promise<string>
  redoHandled(id: string): Promise<void>

  // chat
  /** The client makes the chat's id, so the chat shows at once, and tells the agent here. A failed save takes the chat back (a notice tells the person). Saying it twice is fine (idempotent for its owner). */
  createChat(chat: CreateChatInput): Promise<void>
  /** One page of the person's chats, newest first (`deleted` lists the deleted ones). Each answer carries the `rev` the writes below send as `ifRev`. */
  listChats(opts?: { cursor?: string; limit?: number; deleted?: boolean }): Promise<ChatList>
  /** A chat's history, newest first from `cursor`, and `runs`: the live run and any ended run whose turns aren't all stored yet (attach to each, from 0). Rejects with not found for a chat the person doesn't have. */
  getChat(id: string, cursor?: string): Promise<ChatPage>
  /** A message into the chat: a new run, or a queued turn of its live run (`position` says which). Never waits for the answer. The same `clientTurnKey` with the same text answers the same turn, so a retry never asks twice;
   *  the same key with other text rejects with a conflict (key reused). Other refusals: forbidden (paused, model off, removed), unavailable (draining), conflict (session damaged, waiting for an answer), rate limited (queue full) and invalid. */
  send(chatId: string, input: ChatSendInput): Promise<SendTurnResult>
  /** Ends that turn and keeps the session, so what waits goes next. A turn still waiting is cancelled. Rejects with a conflict (the turn ended) for one that already ended. */
  interrupt(turnId: string): Promise<void>
  /** The hard stop of that turn only (plan S4): the run's other queued turns carry on. A turn still waiting is cancelled. A conflict (the turn ended) once it ended. */
  stop(turnId: string): Promise<void>
  /** The runs the person can attach to now. */
  activeRuns(): Promise<ActiveRun[]>
  /**
   * Follows a run: `onFrame` gets every event after `fromSeq` (default 0) in order, each exactly once, whatever the
   * connection does underneath (dropped frames, a replay after a reconnect, a stale tab). Returns the detach. A run the agent
   * refuses (not the person's, or unknown) calls `onRefused` with the code, and no frame comes.
   */
  attach(runId: string, onFrame: (f: RunFrame) => void, fromSeq?: number, onRefused?: (code: AgentErrorCode) => void): () => void
  /** The chat socket's state: `live`, `held` (the server restarts: reconnecting), `reload` (this build can't read the server's frames) or `grantEnded` (a support grant ended, the chat's data was dropped). */
  link(): LinkState
  onLink(listener: (state: LinkState) => void): () => void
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
  requestTool(key: string, on: boolean): Promise<void>
  requestSkill(name: string): Promise<void>
  /** A skill's page is open: fetches its instructions (`body` in `read().skills`) if they aren't in yet. `read()` changes when
   *  they arrive; it resolves then, or at once when there's nothing to fetch. */
  loadSkill(name: string): Promise<void>
  /**
   * P6a brand skills: deletes one of the brand's own skills (`mine`) by name, at the rev last read. Its maker or an
   * admin may (`canChange`); anyone else, or one of the Inhouse team's skills, is refused. Gone from `read().skills` at
   * once, and back if the server refuses.
   */
  deleteSkill(name: string): Promise<void>
  setToolPaused(key: string, paused: boolean): Promise<void>
  /** The Inhouse team connects (or reconnects) a tool: resolves to the address the page navigates to, to sign in at the tool. */
  connectTool(key: string): Promise<{ authorizeUrl: string }>
  /** The Inhouse team disconnects an OAuth tool. `revoked: false`: its access wasn't removed at the tool, so the team removes the app there too. */
  disconnectTool(key: string): Promise<{ revoked: boolean }>
  forgetMemory(key: string, forgotten: boolean): Promise<void>
  /**
   * P6a: the team facts waiting for an OK, newest first. Read when the Team memory page opens, for someone with
   * `me().can.approveMemory` (an Admin, or the Inhouse team under a grant); anyone else is refused. The demo has none.
   */
  waitingMemory(): Promise<WaitingMemory[]>
  /**
   * P6a: approves (`true`) or rejects a waiting team fact, at the rev the last `waitingMemory()` read. Approved, it joins the
   * team's memory; rejected, it's gone. A stale rev rejects with `conflict` carrying the fact as it is now (read the list
   * again). A conflict showing this same decision already landed (an earlier send's answer was lost) resolves as done.
   */
  reviewMemory(key: string, approved: boolean): Promise<void>
  /** A settings dropdown or text field. Null puts it back to the default. Rejects with `invalid` for a key or value the settings registry (shared/contract/settings.ts) refuses. */
  setSetting(key: string, value: string | null): Promise<void>
  /** A member's photo as a data URL. Null removes it, so initials show; Reset demo brings the sample photo back. */
  setPhoto(memberId: string, dataUrl: string | null): Promise<void>
  sendTeamRequest(req: TeamRequest): Promise<void>
  /**
   * The person withdraws their own open request, named as the team window's row names it (its title and when it was asked).
   * In the product, it resolves once withdrawn. It rejects with not_found if missing or not theirs, `conflict` if
   * already closed, or the network's error. The demo's window handles the session's withdrawal and Undo.
   */
  withdrawTeamRequest(ref: { title: string; at: Instant }): Promise<void>
  /** The bell's notifications, newest first. Stable between changes. */
  listNotifications(): AgentNotification[]
  /** Bell notifications read: the one opened, or every listed one for Mark all as read. */
  markNoticesRead(ids: string[]): Promise<void>

  // library
  /** Every file in the Library that wasn't deleted, newest first. Stable between changes. Follows the demo scenario. */
  listFiles(): LibraryFile[]
  deleteFiles(ids: string[]): Promise<void>
  /** Undo a delete. */
  restoreFiles(ids: string[]): Promise<void>
  /** Adds files to the Library and answers them. Rejects with an `AgentError` (the demo: `unavailable`, with a notice, since nothing is kept). */
  uploadFiles(files: File[]): Promise<LibraryFile[]>
  /** Where a Library file downloads from, or null where it can't (the demo). */
  fileDownloadUrl(id: string): string | null

  /** Take a problem off Today and Approvals for a reason, stamped with the time. Null brings it back (Undo). Approving it clears it too. */
  setAside(id: string, reason: SetAsideReason | null): Promise<void>
  /** Run a routine now, outside its schedule. `id` is the routine's own `id`. */
  runRoutine(id: string): Promise<RoutineRun>
  /** A routine's own recent runs, newest first (at most `ROUTINE_RUNS_MAX`). Rejects (not found) for a routine it doesn't have. */
  routineRunHistory(id: string): Promise<RoutineRunHistory>
  deleteRoutine(id: string): Promise<void>
  /** Undo a routine delete. */
  restoreRoutine(id: string): Promise<void>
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

  // ---------- P2: who is signed in, the team, support access, paging and retry (p2-design.md section 11) ----------
  // Every write to a record sends the record's last `rev` as `ifRev`. A stale one rejects with `conflict` and `current`; the
  // snapshot already holds the current value, so the UI says "Someone changed this. It's now X."
  /** Who is signed in and what they may do. Null while loading. A synchronous snapshot, stable between changes. */
  me(): Me | null
  /** Rejects with `conflict` (reason: already a member) for an email that is already on the team, `forbidden` for a person who can't invite. */
  inviteMember(input: InviteInput): Promise<void>
  /** Rejects with `conflict` (reason: the last Admin) when it would leave no Admin. */
  setMemberRole(id: string, role: MemberRole): Promise<void>
  /** Rejects with `conflict` (reason: the last Admin) for the last Admin. */
  removeMember(id: string): Promise<void>
  /** Gives the Inhouse team access for 1, 4, 24 or 72 hours. Rejects with `conflict` (reason: a grant is live) while a grant is live. The grant shows in `read().people.supportGrant`. */
  grantSupport(hours: number): Promise<void>
  endSupportGrant(id: string): Promise<void>
  /** The next page of a list. Does nothing when `read().more` says there is none. */
  loadMore(list: 'audit' | 'members'): Promise<void>
  /** Reads a resource again after its read failed (`read().resources[resource].status` is `error`). */
  retry(resource: ResourceKey): Promise<void>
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
  /** Route 41: one chat file's bytes, and the name the server gave it (null when it gave none). Rejects with an `AgentError`. The demo serves a sample file. */
  downloadFile(fileId: string): Promise<{ blob: Blob; name: string | null }>
  /** Whether this client keeps attachments on the server (the real one). The demo doesn't: its files stay in the composer and the send names them by a made-up id. */
  uploadsFiles(): boolean
  /** Route 39: keeps `file` in the chat (which must exist) and answers its id. Rejects with an `AgentError` (a refusal has its `reason`) or `UploadCancelled` when `signal` aborts. */
  uploadFile(chatId: string, file: File, signal?: AbortSignal): Promise<{ fileId: string; name: string }>
  /** Closes the chat socket. Sign out calls it first, so nothing is followed while the sign-in ends (a no-op where there is no socket). */
  disconnect(): void
  /** Where signing out goes (`/cdn-cgi/access/logout` in the product), or null where there is no sign-in (the demo). */
  signOutUrl(): string | null

  // ---------- P5 (p5-w4): the Slack channels listed for notices (Settings, Slack notices) ----------
  /** The listed channels, the alerts mark and the list's `rev`. */
  listNotifyChannels(): Promise<NotifyChannelList>
  /** One page of the public Slack channels the connected account can list; a shared or non-member one comes `disabled`. Rejects with `unavailable` (its reason says Slack isn't connected) while Slack is paused, needs a reconnect or isn't connected. Admins and the Inhouse team only. */
  availableNotifyChannels(cursor?: string): Promise<AvailableChannels>
  /** Saves the whole list. Rejects with `conflict` and a reason (REASON's notice channel list in shared/contract/error-codes.ts) for a channel Slack refuses, or with the current list as `current` for a stale `ifRev`. */
  saveNotifyChannels(input: PutNotifyChannels): Promise<NotifyChannelList>

  // ---------- Stage 1 M2 (N18): the agent's actions, the permissions and the questions ----------
  // Plain calls: none changes the snapshot or sends a notice. Each resolves with the server's answer or rejects with an
  // `AgentError`, and the card that asked says what happened. A 401, or a 403 for someone who left the team, puts the
  // client in the signed-out state as any read does. The demo's actions and permissions are its sample ones
  // (mock-actions.ts); it has no questions: that list is empty and every answer is refused (not found).
  /** Route 120: the cards this person may see, newest first, narrowed to some states or one chat. */
  actions(filter?: ActionFilter): Promise<ActionCard[]>
  /** Route 121: one card. Rejects with not found for one this person may not see. */
  action(id: string): Promise<ActionCard>
  /**
   * Route 122: answers a waiting card at the rev it was read at: `once` and `always` an ask card, `approve` an exact one,
   * `deny` either. Resolves to the card after the answer. A stale rev, or a card another answer moved first, rejects with
   * `conflict` and the card as it is now in `current`; one this person may not answer with `forbidden`. A batch's answer
   * (Stage 1 M3) carries `covers`, the items and totals the card showed; a single card's never does. Items after `upTo`
   * (added while it was open) move to a new card.
   */
  answerAction(id: string, ifRev: number, choice: ActionChoice, covers?: BatchCovers): Promise<ActionCard>
  /** Route 123: takes an approved action back during its hold. Once it started going out: `conflict` with the card as it is now. */
  undoAction(id: string, ifRev: number): Promise<ActionCard>
  /**
   * Route 124: says whether a "Needs a check" action went out (`sent`) or not (`failed`). The approver or an admin only. A
   * batch's unclear items are settled one at a time: `item` is its position (Stage 1 M3); a single card's takes none.
   */
  resolveAction(id: string, ifRev: number, outcome: ActionResolution, item?: number): Promise<ActionCard>
  /**
   * Route 126 (Stage 1 M3, N25): the asker takes back their own waiting single card (`can.withdraw`, an admins card they
   * can't answer). A card no longer waiting: `conflict` with the card as it is now.
   */
  withdrawAction(id: string, ifRev: number): Promise<ActionCard>
  /**
   * Route 191 (Stage 1 M5, N67): takes back a sent background tag action: it resolves to the reversal's card (`reverses` names the
   * original). An active Admin only (`can.reverse`); one reversal per action. A card that can't be taken back: `conflict` with the
   * card as it is now. Until M5-U3 fills it, it refuses.
   */
  reverseAction(id: string, ifRev: number): Promise<ActionCard>
  /** Route 125 (Stage 1 M3, N22): one page of a batch's items after position `after` (0 for the first). A single card has none (not found). */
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
  /** Route 140: the open questions asked of this person, oldest first. */
  questions(): Promise<Question[]>
  /**
   * Route 141: answers a question with one of its options, exactly. Resolves to the answered question. Answered by someone
   * else, expired or withdrawn: `conflict` with the question as it is now; `unavailable` when the answer is kept but the
   * waiting turn couldn't be reached (the same answer again goes on).
   */
  answerQuestion(id: string, choice: string): Promise<Question>

  // ---------- Stage 1 M3-C (N26): the Inhouse ceiling, "What the agent can do" ----------
  // Plain calls like the M2 ones above. The demo is the admin's view: the list is read-only for them and a change is refused.
  /** Route 150: every write operation with its limits. The Inhouse team and admins only (a member is refused). */
  ceiling(): Promise<CeilingList>
  /**
   * Route 151: sets one operation's whole row at the `rev` it was read at (null for one with no row yet). The Inhouse
   * team only, while editing is on in this build (else `forbidden`, its reason saying editing is switched off, or for an admin that the row is read-only). Resolves to the row after
   * it. A stale rev: `conflict` with the row as it is now in `current`.
   */
  setCeiling(operation: string, input: UpdateCeilingInput): Promise<CeilingRow>

  // ---------- Stage 1 M1-D (N3, N18): long jobs ----------
  // Plain calls like the M2 ones above. The demo has no jobs: `job` answers null and `cancelJob` is refused (not found).
  /** Route 100: the chat's newest job, or null when it has none, so a reload shows it with no live turn. */
  job(chatId: string): Promise<Job | null>
  /** Route 101: the chat owner's Cancel. Resolves to the job after it (one that had already ended, as it is). */
  cancelJob(jobId: string): Promise<Job>

  // ---------- Stage 1 M4-U1: connecting a tool by address ----------
  /** The Inhouse team's connect-by-address calls (routes 160 to 169). */
  readonly connections: ConnectionsClient

  // ---------- Stage 1 M5-A: Proactive mode ----------
  /** Proactive's settings and channels (routes 180, 181, 189 and 190). */
  readonly proactive: ProactiveClient
  /** The watchlist (routes 183 to 187). */
  readonly watchlist: WatchlistClient
}

/** The longest chat title a person can set. Longer titles are cut. */
export const CHAT_TITLE_MAX = 80
