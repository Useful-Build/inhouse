// What the demo's chat engine (mock-chat.ts) takes from the mock: kept apart so the engine's file holds only the engine.
import type { ErrorReason } from '../../shared/contract/common'
import type { MockActions } from './mock-actions'
import type { MockJobs } from './mock-jobs'
import type { MockRun, RunInfo, ScriptedTurn } from './mock-saved'
import type { AgentErrorCode, Instant, StoredMessage } from './types'
import type { MessagePart } from '../../shared/contract/chat'
import type { TurnFile } from '../../shared/contract/runs'

/** What the engine takes from the mock: its state, the sample this.h.k.chats and the pieces it shares (scripts, saved run info, rejections). */
export interface Host {
  state: import('./types').AgentState
  demo: import('./types').DemoContext
  startedAt: number
  seen: Record<string, number>
  created: Set<string>
  createdInfo: Map<string, { title: string; at: Instant }>
  mockRuns: Map<string, MockRun>
  history: Map<string, StoredMessage[]>
  runInfo: Map<string, RunInfo>
  scripted: ScriptedTurn | null
  k: { chats: import('./types').ChatThread[]; ME_ID: string; SESSION: string; FINISHED: string; THINKING_STEP_MS: number; tools: import('./types').ToolsData; traceKey(t: string): import('./data').TraceKey; meName(): string }
  commit(next: Partial<import('./types').AgentState>): boolean
  read(): import('./types').AgentData
  rev(rec: string, base: number): number
  rejected(code: AgentErrorCode, text: string, tell: boolean, extra?: { reason?: ErrorReason; current?: Record<string, unknown> }): Promise<never>
  notify(n: import('./types').AgentNotice): void
  knownChat(id: string): boolean
  chatBase(id: string): { id: string; title: string; at: Instant; openedAt: Instant | null } | undefined
  chatUniverse(): { id: string; title: string; at: Instant; openedAt: Instant | null }[]
  summary(c: { id: string; title: string; at: Instant; openedAt: Instant | null }): import('./types').ChatSummary
  lastAt(id: string, began: Instant): Instant
  cursorOf(key: string): string
  keyOf(cursor: string): string | null
  saveRunInfo(id: string, info: RunInfo): void
  saveRoutine(part: Extract<MessagePart, { type: 'routine' }>, replaces: string | undefined, info: RunInfo): MessagePart
  takeBack(replaced: string, info: RunInfo): void
  traceOf(id: string): import('./types').Trace | null
  loadJobs(): Promise<MockJobs>
  loadedJobs(): MockJobs | null
  loadActions(): Promise<MockActions>
  questionAsked(): void
  loadedActions(): MockActions | null
  /** The cards still waiting of the question `turnId` is part of are taken back: another is asked in its place. `messages`: the chat's. */
  takeBackCards(messages: readonly StoredMessage[], turnId: string): void
  /** A run the server opened by itself (a check-back's), told to whoever follows live notices, as the server's `run.started`. */
  announceRun(run: { runId: string; chatId: string }): void
  /** A run ended: a fix it worked on may stand somewhere else now. */
  runEnded(): void
  /** A file an answer saved, marked while it's in the Library's trash. */
  asKept(f: TurnFile): TurnFile
  /** The files a chat's answers saved, less the drafts and the ones in the Library's trash. */
  inLibrary(saved: readonly TurnFile[] | undefined): TurnFile[]
  /** What a delete card can list: the demo Library's live files, and the ones this chat saved. */
  deletable(saved: readonly TurnFile[] | undefined): Pick<import('./types').LibraryFile, 'id' | 'name' | 'type' | 'size'>[]
}
