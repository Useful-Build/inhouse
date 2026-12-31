// The UI store's types and the small selectors screens call with them (store.ts is the entry).
import type { StoreApi } from 'zustand'
import { agent } from '../agent'
import type { AgentData, AgentState, Attachment, ChatMessage, Instant, Scenario, SetAsideReason, SkillDef } from '../agent/types'
import type { ChatView } from '../screens/chat/view'
import type { TurnFile } from '../../shared/contract/runs'
import type { PanelFile, SidePanel } from './side-panel'

export type Page = 'today' | 'library' | 'chats' | 'approvals' | 'routines' | 'activity' | 'apps' | 'app' | 'connect' | 'skills' | 'skill' | 'memory' | 'usage' | 'results' | 'settings'
/** Whose memory the Memory page shows: the team's or the person's own. */
export type MemoryOf = 'team' | 'you'
export type Pop = null | 'notif' | 'me' | 'help' | 'rules'
export type Ambient = 'When Inhouse agent works' | 'Always' | 'Off'
export type ActivityFilter = 'all' | 'change'
export type UsageTab = 'person' | 'job' | 'model' | 'tool'
/** A skill's name as it shows in its page's link: "Morning check" is "morning-check". */
export const skillSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'skill'
/**
 * Every skill's link, one per skill: Inhouse's built-in skills first, then the team's own (made in a chat). A skill whose
 * name makes a slug already taken gets "-2", "-3" and so on, so a team-made "Reorder check" never opens the built-in one.
 */
export const skillSlugs = (data: { skills: SkillDef[] }, state: { skillsExtra: SkillDef[] }): Map<SkillDef, string> => {
  const out = new Map<SkillDef, string>()
  const taken = new Set<string>()
  for (const s of data.skills.concat(state.skillsExtra)) {
    const base = skillSlug(s.n)
    let slug = base
    for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`
    taken.add(slug)
    out.set(s, slug)
  }
  return out
}
/** The skill a page's slug names (`skillSlugs`). */
export const skillBySlug = (data: { skills: SkillDef[] }, state: { skillsExtra: SkillDef[] }, key: string): SkillDef | undefined => {
  for (const [s, slug] of skillSlugs(data, state)) if (slug === key) return s
  return undefined
}

/** A chat in the lists: one the person started in this session (listed in Recent chats and See all until Reset demo) or
 *  the agent's. `at` is when it was last active: the lists show it and group by its day. */
/** `made`: the product's server confirmed the create of a chat started in this tab (the saved session drops it then). */
export interface ChatEntry { id: string; title: string; at: Instant; pinned?: boolean; naming?: boolean; made?: true }

/** Every chat that wasn't deleted, newest first (the ones started here, then the agent's), with the person's titles. A chat
 *  started here that the agent lists too (the real client lists it once saved) is listed once, as the agent's. Once its
 *  create is confirmed (`made`) only the agent's list says it exists: missing there, it was deleted elsewhere. */
const liveChats = (data: AgentData, started: ChatEntry[], st: AgentState): ChatEntry[] => {
  const agents = new Set(data.chat.chats.map(c => c.id))
  // A chat still waiting for its short title (`naming`, set from the first send to the run's end) draws a quiet bar in place
  // of its words, but only while the title is still the cut it was made with: the side model's title shows the moment the
  // agent lists it, mid-run. A title the person gave shows at once.
  const naming = new Map(started.filter(c => c.naming).map(c => [c.id, c.title]))
  return [...started.filter(c => !c.made && !agents.has(c.id)), ...data.chat.chats].filter(c => !st.chatDeleted[c.id])
    .map(c => ({ id: c.id, title: st.chatTitles[c.id] ?? c.title, at: c.at, pinned: !!st.chatPinned[c.id], naming: naming.get(c.id) === c.title && st.chatTitles[c.id] === undefined }))
}

/** The chat list the sidebar, See all and the top bar read: deleted chats hidden, pinned ones first, then newest first. */
export const chatEntries = (data: AgentData, started: ChatEntry[], st: AgentState): ChatEntry[] => {
  const all = liveChats(data, started, st)
  return [...all.filter(c => c.pinned), ...all.filter(c => !c.pinned)]
}

/** The newest chat that wasn't deleted, pinned or not. Undefined when every chat was deleted. */
export const newestChat = (data: AgentData, started: ChatEntry[], st: AgentState): ChatEntry | undefined => liveChats(data, started, st)[0]

/**
 * How long a toast shows, by what it says: `brief` a confirmation or plain notice, `undo` one with Undo, `error` a
 * failure or refusal, `stays` until dismissed (only a step the person must take outside the app). Times in store-toasts.ts.
 */
export type ToastTier = 'brief' | 'undo' | 'error' | 'stays'
/**
 * One toast in the stack. `ms` is how long it shows, null for a toast that stays (Toasts.tsx counts it down, pausing on
 * hover and focus). `key` names it, so a toast with the same key replaces it in place.
 */
export interface Toast { id: number; text: string; icon: string; undo?: () => void; ms: number | null; key?: string }
/** `tier` defaults to `undo` with an Undo, `error` with the error glyph, else `brief`. */
interface ToastOpts { undo?: () => void; tier?: ToastTier; icon?: string; key?: string }

/** A chat that is answering: the agent's run id once it started, the thinking line, the ask that owns it, and the
 *  messages sent into it that wait for their turn (`turn.started` shows each with its quote and files). */
export interface ChatRun {
  runId: string | null
  /** The turn being answered, once it starts: what Stop ends. */
  turnId: string | null
  token: number
  sent: QueuedMsg[]
  /** Stop was pressed while the send was still on its way. */
  stopAsked?: true
  /** Sends into this chat still on their way (a send into a run that is only ending keeps the chat answering). */
  sends: number
  /** The turn the newest send started, before the run's events say more: Stop ends it during the start-up. */
  asked: string | null
}

/**
 * Whether a chat is answering (U-01): from its view, not from the run's life. A run lives on after its turn ended (the
 * runner's release), and in that window Stop, Enter and the sidebar dot must already be back to normal. Answering: a send
 * on its way, a turn starting, live or waiting in the run, a held end not yet settled, or the chat's job running. A
 * message queued behind a question the chat waits on doesn't count: the person is the one to go on.
 */
export function isAnswering(r: ChatRun | undefined, v: ChatView | undefined): boolean {
  if (!r) return false
  if (r.runId === null || r.sends > 0 || !v) return true
  if (v.live !== null || v.starting !== null || v.pendingEnd !== null || (v.queued.length > 0 && !v.waiting) || v.job?.state === 'running') return true
  if (r.asked === null || v.waiting) return false
  const t = Object.hasOwn(v.turns, r.asked) ? v.turns[r.asked] : undefined
  return t === undefined || t.state === 'queued' || t.state === 'live'
}
/** Whether chat `chatId` is answering (its sidebar and list dot). */
export const chatAnswering = (s: Pick<UiState, 'runs' | 'views'>, chatId: string): boolean => isAnswering(own(s.runs, chatId), own(s.views, chatId))
/** Whether the open chat is answering: Stop in the composer, Enter queues, Regenerate and Edit wait. */
export const openAnswering = (s: Pick<UiState, 'fresh' | 'chatId' | 'runs' | 'views'>): boolean => {
  const key = openChatKey(s, agent.read())
  return key !== null && chatAnswering(s, key)
}
/** A message typed while its chat was answering: it waits above the composer until the answer ends, or goes now.
 *  `paused`: its send failed, or Stop or a reload stopped the answer it waited for, so it goes only by Send now (D).
 *  `sending`: the agent is being told (its files are up), or is taking it out of its own queue: nothing can be done with it until it answers.
 *  `lostFiles`, `lostQuote`: it had files or a quote that a reload of the product didn't keep. */
export interface QueuedMsg { id: string; text: string; quote?: string; atts?: Attachment[]; model: string | null; paused?: true; sending?: true; lostFiles?: true; lostQuote?: true }
/** Editing a question already sent (M11): it goes in place of the question and its answer. `saved` is what the composer
 *  held before, put back on cancel and after sending. */
export interface EditingMsg { chatId: string; id: string; hide: string[]; saved: { text: string; atts: Attachment[]; replyTo: string | null } }
/** What the person added to a chat in this session: messages, and seeded or earlier messages they deleted. */
export interface ChatAdds { extras: ChatMessage[]; hidden: Record<string, true> }
export type LibraryView = 'gallery' | 'list'

/** The agent's newest chat, the one a plain `#/chats` opens before any chat was picked. Null when it has none (day one). */
export const defaultChatId = (data: AgentData): string | null => data.chat.chats.at(0)?.id ?? null

/** The chat whose messages are in `extras`: the open one, null for a new chat (or when there are no chats at all). */
export const openChatKey = (s: Pick<UiState, 'fresh' | 'chatId'>, data: AgentData): string | null =>
  s.fresh ? null : s.chatId ?? defaultChatId(data)

/** Whose tool switches a composer shows and a send takes: the open chat's, or the next chat's (`''`) on Today and in a new chat. */
export const toolsScope = (s: Pick<UiState, 'fresh' | 'chatId'>, data: AgentData, variant: 'today' | 'chat'): string =>
  variant === 'today' ? '' : openChatKey(s, data) ?? ''

/** The file the chat's side panel shows: only beside its own chat, open on the Chats page, on a desktop. */
export const shownPanel = (s: Pick<UiState, 'phone' | 'page' | 'chatList' | 'fresh' | 'chatId' | 'sidePanel'>): PanelFile | null =>
  s.phone || s.page !== 'chats' || s.chatList || s.sidePanel.open === null || s.sidePanel.open.chatId !== openChatKey(s, agent.read()) ? null : s.sidePanel.open.file

/** The open chat's run, or undefined when it isn't answering (a new chat, or no chat at all, never is). */
export const openRun = (s: Pick<UiState, 'fresh' | 'chatId' | 'runs'>): ChatRun | undefined => {
  const key = openChatKey(s, agent.read())
  return key === null ? undefined : own(s.runs, key)
}

/**
 * A chat's stored messages in the order the agent stored them (by position), and where the page before them starts.
 * `files`: what the read pages' turns saved (each once), for their chips after a reload.
 */
export interface ChatHistory {
  messages: ChatMessage[]; files: TurnFile[]; next: string | null; state: 'loading' | 'ready' | 'error'
  /** The task is from Slack: where it's asked instead of here, or null while Inhouse doesn't work there. */
  slack?: string | null | undefined
  /** Read before a gap in the live updates (the socket dropped, the window was away): a turn may have come and gone unseen, so the newest page is read again when the chat shows. */
  stale?: true
  /** The read answered "not found" for a chat this tab didn't start: a stale or typed link, a deleted chat. The app moves on from it (App.tsx). */
  gone?: true
}

export interface UiState {
  // demo switches (dev only)
  scenario: Scenario
  ambient: Ambient
  animateMark: boolean
  /** Who the demo shows the signed-in person as: an admin, or a member (their own cards only, no admin controls). */
  viewAs: 'admin' | 'member'
  /** The demo switches panel is open. */
  demoOpen: boolean

  // navigation
  page: Page
  appKey: string
  /** The connection the connect dialog (`connect`) opens, by its slug; empty for a new one (the address step). */
  connectKey: string
  /** A catalog entry (its key) whose Connect opened the connect dialog: the dialog takes it and clears it; '' for none. */
  connectEntry: string
  /** The tab a tool page opens on next (Check for updates opens Permissions); it takes it and clears it. */
  toolTab: 'permissions' | null
  /** The tool whose own page is removing it: its leaving the list is this person's doing, not a link to a page that doesn't exist. */
  removingTool: string | null
  /** The open skill's page (`skill`): the skill's slug, from `skillSlugs`. */
  skillKey: string
  /** The routine whose panel Routines opens when it next shows (a chat's routine card's Open); it takes it and clears it. */
  routineOpen: string | null
  setTab: string
  /** The group (its title) the Settings page opens on, in place of its top. The page clears it once there. */
  setGroup: string | null
  /** Settings' invite window, by where it was opened: the Members page's own button, or the account menu. Closed when null, and by leaving Settings. */
  inviting: 'page' | 'menu' | null
  memoryOf: MemoryOf
  /** The review window. */
  openId: string | null
  /** The list the review window was opened from (Today's needs-you cards, Approvals' waiting drafts): what "1 of N" steps through. */
  queue: string[]
  pop: Pop
  traceId: string | null
  /** The toast stack, oldest first. */
  toasts: Toast[]
  phone: boolean
  sideOpen: boolean

  // drafts in the panel
  editing: string | null

  // composer
  todayDraft: string
  /** The card attached to Today's composer by Ask Inhouse, kept with the draft across leaving Today and a reload. */
  todayAbout: AttachedCard | null
  chatDraft: string
  atts: Attachment[]
  /** New Task's words came back without the files added with them: said over its composer until the words go or a file is added. Not saved. */
  draftLostFiles: boolean
  /** Chosen model id, or null for the agent data's default. */
  modelSel: string | null
  /**
   * The composer's tool switches ("Tools read in this chat"), by chat (`toolsScope`): each chat keeps its own, and a key
   * set true is a tool switched off there. `''` is the next chat's (Today's composer, a new chat's), handed to the chat
   * its first question starts.
   */
  toolOff: Record<string, Record<string, boolean>>

  // chat
  /** The open chat, or null for the newest one. */
  chatId: string | null
  /** Showing the list of all chats instead of a conversation. */
  chatList: boolean
  fresh: boolean
  extras: ChatMessage[]
  hidden: Record<string, true>
  /** Chats started in this session, newest first. */
  started: ChatEntry[]
  /** What was added to chats the person left, by chat id, for when they come back. */
  stash: Record<string, { extras: ChatMessage[]; hidden: Record<string, true> }>
  replyTo: string | null
  /** Every chat that is answering, by chat id. Several may answer at once; leaving a chat doesn't stop its answer.
   *  The open chat's run is `openRun(state)`. */
  runs: Record<string, ChatRun>
  /** What each chat's run events built (queued turns, notices, a damaged session). Not saved: a reload attaches again. */
  views: Record<string, ChatView>
  /** What the agent holds of a chat's past (`getChat`), by chat id: read when a chat that has no seed turns opens. Not saved. */
  history: Record<string, ChatHistory>
  /** Messages waiting for a chat's answer to end that the agent doesn't hold (it hasn't answered their send, or it failed), by chat id, oldest first. Saved (D7): after a reload they wait paused. */
  queued: Record<string, QueuedMsg[]>
  /** The question being edited in the composer, or null. */
  editMsg: EditingMsg | null
  /** The Library's view, kept across a reload. */
  libraryView: LibraryView

  // page filters
  actFilter: ActivityFilter
  usageTab: UsageTab
  /** Index into the usage months, 0 being this month. */
  usageMonth: number
  /** The month or week Results shows; null: this month. */
  resultsPeriod: string | null

  // ---------- conversation ----------
  /** Thumbs up or down on an answer, by the id of the turn's first answer message (stable while it streams). Kept for the session, cleared by Reset demo. */
  feedback: Record<string, 'up' | 'down'>
  /**
   * A card of several questions answered part way, by question id: the answers given so far, so a reload asks the next
   * one, not the first again. Saved like a draft; gone once the card is sent or no longer waits.
   */
  questionSteps: Record<string, SavedStep[]>
  /** Phone: Settings shows its menu alone, not the selected page. Desktop shows both and ignores it. */
  setMenu: boolean
  /** Desktop: the person expanded the sidebar on Settings, which opens with the icon rail. Forgotten as they leave Settings. */
  settingsSideOpen: boolean

  /** The command palette (⌘K) is open. */
  palette: boolean
  /** Desktop: the sidebar is the icon rail. A UI preference saved per browser; the phone drawer ignores it. */
  sideCollapsed: boolean
}

export interface UiActions {
  /** Shallow update for simple UI fields. */
  patch(p: Partial<UiState>): void
  go(page: Page, extra?: Partial<UiState>): void
  openTool(key: string): void
  /** Opens a skill's page by its link slug (`skillSlugs`). */
  openSkill(key: string): void
  openSettings(tab: string): void
  /** Opens the review window. `queue` is the list it was opened from, in its order, for stepping. */
  openProblem(id: string, queue?: string[]): void
  /** Moves the open review window to another problem in its queue. */
  stepProblem(id: string): void
  closeProblem(): void
  openPop(pop: Pop): void
  closeOverlays(): void
  /** Adds a toast to the stack and returns its id. */
  showToast(text: string, opts?: ToastOpts): number
  /** Removes one toast, by id or key. */
  dismissToast(idOrKey: number | string): void
  /** The Undo button: runs the toast's undo, then removes that toast. */
  runToastUndo(id: number): void
  /** For an undo closure: removes the toast whose Undo is running. Does nothing outside an Undo; never clears the stack. */
  clearToast(): void
  openTrace(id: string): void
  /** Opens New Task, with the words left in it, or with `prefill` in their place. */
  newChat(prefill?: string): void
  /** Open one of the chats in the sidebar or in See all. */
  openChat(id: string): void
  /** See all: the list of every chat. */
  openChatList(): void
  /** `replacesRun`: the run whose answer this replaces (Regenerate, Try again), so the agent doesn't make its routine or skill twice.
   *  `replacesTurn`: a turn of the question this replaces (an edited one too): its cards still waiting are withdrawn, known after a reload as well.
   *  `fromComposer`: the open composer's Send, which sends its quote and files and clears it. Any other ask (a suggestion,
   *  Try again) sends only its own `quote` and `atts` and leaves the composer's draft, files and quote as they are; a
   *  composer send takes `quote` when it has no reply quote of its own; Today's takes only `quote` (a card attached there). */
  ask(question: string, opts?: { replacesRun?: string; replacesTurn?: string; fromComposer?: boolean; quote?: string; atts?: Attachment[]; priority?: 'now' }): Promise<void>
  /** Stops one chat's answer (the open chat's by default) and notes it in that chat. */
  stopRun(chatId?: string): void
  /** Switches a tool on or off in one chat's composer (`scope`, as `toolsScope` gives it). */
  switchTool(scope: string, key: string, on: boolean): void
  /** Try again on a failed answer: a failed send goes again under its own key (once, however often it reached the agent); a failed turn is asked as a new question that replaces its run, with its quote and files. */
  retryAnswer(lineId: string, trace: string, question: string): void
  /** The open composer's message waits for the open chat's answer to end. */
  queueMessage(): void
  /** A waiting message goes now: the answer stops (a note says so) and this one is answered in the same run. */
  sendQueuedNow(id: string): void
  /** Takes a waiting message out of the open chat's queue and returns it (Remove, or Edit putting it back). */
  unqueue(id: string): QueuedMsg | undefined
  /** U-02: the id a message was first shown under here (`local-…` before its send named it): the thread's row key, so a
   *  question keeps its row (and its DOM node) when it takes its stable id. Any other message's own id. */
  rowKeyOf(id: string): string
  /** Edit of a sent question: its text, quote and files go in the composer, which shows "Editing" until sent or cancelled. */
  startEdit(m: Extract<ChatMessage, { role: 'user' }>, hide: string[]): void
  /** Leaves editing: the composer gets back what it held before. */
  cancelEdit(): void
  /** Sends the edited question in place of the old one and its answer. */
  sendEdit(): void
  /** Deletes messages from a chat, with Undo that works from any chat. */
  deleteMessages(chatId: string, ids: string[]): void
  /** Resolves with null once approved, or with why it wasn't (the agent's notice also says so); it never rejects. */
  approve(id: string): Promise<string | null>
  undoHandled(id: string): void
  togglePause(): void
  setDemo(p: Partial<Pick<UiState, 'scenario' | 'ambient' | 'animateMark' | 'viewAs'>>): void
  resetDemo(): void

  /** Snooze, dismiss or don't send a problem, with Undo in the toast. */
  setAside(id: string, reason: SetAsideReason): void
  /** Settings from the account menu: on a phone the menu shows first, on desktop this tab. */
  openSettingsMenu(tab: string): void
  // ---------- managing chats ----------
  /** Empty keeps the old title; the chat's own title clears the person's. */
  renameChat(id: string, title: string): void
  pinChat(id: string, pinned: boolean): void
  /** Copies the chat's full URL. */
  copyChatLink(id: string): void
  /** Asks the composer to open its model menu (a switched-off model's failed answer offers it). */
  openModelMenu(): void
  /** Reads a chat's history (the newest page, or with `more` the page before what is shown). A chat with seed turns has none to read. */
  loadHistory(chatId: string, more?: boolean): void
  /** Reads a chat's newest page ahead of its opening (the pointer rests on its row, or the row takes focus), so it paints from memory. At most 3 at a time; a chat already held reads nothing. */
  prefetchChat(chatId: string): void
  /** Reads these chats' newest pages ahead, in order, through the same 3 at a time as `prefetchChat` (the newest chats once the list is in and the page is idle). */
  warmChats(chatIds: readonly string[]): void
  /** Drops every chat page this tab holds (sign out, or another person signed in). */
  dropKeptChats(): void
  /** Follows the answers the agent is writing now (an answered question's resume starts one the open chat didn't ask for). */
  followActiveRuns(): void
  /** The recovery for a chat whose session is damaged: the history stays and the next message starts fresh. */
  resetSession(chatId: string): void
  /** Deletes with an Undo toast. Deleting the open chat opens the newest one left, or a new chat. */
  deleteChats(ids: string[]): void
  /** Desktop: collapse the sidebar to its icon rail, or expand it. Saved per browser, except on Settings (`settingsSideOpen`). */
  toggleSidebar(): void

  // ---------- conversation ----------
  /**
   * Asks a question again in place of its answer: the question and answer (`hideIds`) are hidden and the question is
   * asked anew at the end of the chat, with its quote and attachments. The composer's draft, reply and attachments stay.
   * Its cards still waiting are withdrawn, unless `keepsCards`: a stopped answer's Retry leaves them on the screen, waiting.
   */
  regenerate(hideIds: string[], question: { text: string; quote?: string; atts?: Attachment[] }, keepsCards?: boolean): void
  /** Thumbs up or down on an answer; the same rating again clears it. */
  rateAnswer(id: string, rating: 'up' | 'down'): void
  /** Question `id`'s answers given so far (`questionSteps`); none forgets them. */
  keepQuestionSteps(id: string, steps: SavedStep[]): void
}
export type SetUi = StoreApi<UiState & UiActions>['setState']
export type GetUi = StoreApi<UiState & UiActions>['getState']
/** A record's own entry: a chat id from the hash (`constructor`) never reads the object's prototype. */
export const own = <T,>(o: Record<string, T>, key: string): T | undefined => (Object.hasOwn(o, key) ? o[key] : undefined)
export const without = <T,>(o: Record<string, T>, key: string): Record<string, T> => { const { [key]: _gone, ...rest } = o; return rest }

// ---------- composer drafts ----------
// Each composer keeps its own text and files: Today, and every chat by id. The open one lives in todayDraft,
// chatDraft and atts (what the screens and ask() read); the others wait in `drafts` until their composer opens again.

/** `lostFiles`: New Task's, whose files don't wait with its words. */
export interface ComposerDraft { text: string; atts: Attachment[]; lostFiles?: true }
/** The card attached to Today's composer by Ask Inhouse: its short question fills the field, its facts go as the quote. `task` is the task open in the app when it was attached. */
export interface AttachedCard {
  id: string
  title: string
  quote: string
  task: string | null
  /** The question Ask Inhouse put in the field, so its unedited text can be told from words the person typed. */
  question: string
}
/**
 * A question of a card of several, answered before the last one is (ComposerQuestion.tsx): its option by index (the
 * agent's words aren't saved), or the person's own words.
 */
export type SavedStep = number | { text: string }

// Declaration merging adds these to UiState and UiActions above.
export interface UiState {
  /** The drafts of the composers that aren't open, by composerKey(). */
  drafts: Record<string, ComposerDraft>
  /** Bumped to ask the open composer to take focus (setComposerText with focus). */
  composerFocus: number
  /** The chat's composer that opens next focuses Attach, not its field: the words put in it need a file. It clears this. */
  attachFirst: boolean
  /** Bumped to ask the chat's composer to open its model menu. */
  modelMenuAsk: number
}
export interface UiState {
  /** The chat's side panel (side-panel.ts): the page or sheet it shows, and the files it opened by itself. Not saved. */
  sidePanel: SidePanel
  /** The side panel fills the room right of the sidebar, over the chat (its Full screen). Off when it closes. Not saved. */
  panelFull: boolean
}
export interface UiActions {
  /** Opens the side panel on a file of chat `chatId` (its chip). */
  openSidePanel(chatId: string, file: PanelFile): void
  closeSidePanel(): void
  setPanelFull(full: boolean): void
}

export interface UiActions {
  /** Puts text into the open composer (Today's, or the open chat's), replacing its draft. `focus` focuses it, caret at the end. */
  setComposerText(text: string, opts?: { focus?: boolean }): void
}

/** New Task's composer, by the word its address uses (`#/chats/new`), so no chat's id is ever this. */
export const NEW_TASK = 'new'
/** Which composer is open: 'today', a chat's id, New Task's, or null (the list of chats, or a page without one). */
export const composerKey = (s: UiState): string | null =>
  s.page === 'today' ? 'today' : s.page === 'chats' && !s.chatList ? openChatKey(s, agent.read()) ?? NEW_TASK : null

/** The drafts without the one under `key`. */
export const dropDraft = (drafts: UiState['drafts'], key: string | null): UiState['drafts'] => {
  if (key === null || !Object.hasOwn(drafts, key)) return drafts
  const { [key]: _gone, ...rest } = drafts
  return rest
}

export const composerActions = (set: (f: (s: UiState) => Partial<UiState>) => void): Pick<UiActions, 'setComposerText' | 'switchTool'> => ({
  setComposerText: (text, opts) => set(s => ({
    ...(s.page === 'today' ? { todayDraft: text } : { chatDraft: text }),
    composerFocus: opts?.focus ? s.composerFocus + 1 : s.composerFocus,
  })),
  switchTool: (scope, key, on) => set(s => ({ toolOff: { ...s.toolOff, [scope]: { ...s.toolOff[scope], [key]: !on } } })),
})
