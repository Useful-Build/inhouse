// UI state and the actions screens call. Domain state lives in the agent
// (the client behind src/agent/index.ts); this store holds navigation, overlays, composer and chat UI.
import { create } from 'zustand'
import { agent, demo as demoControls } from '../agent'
import type { Attachment, ChatMessage, RunFrame } from '../agent/types'
import { AgentError, SCENARIOS } from '../agent/types'
import { REASON } from '../../shared/contract/error-codes'
import { NO_MODEL_TEXT, RELOAD_NOTE, RUN_FAILED, STOPPED_NOTE, emptyView, upsert } from '../screens/chat/notes'
import { heldFile, dropFile } from './pending-files'
import type { AbortSet } from '../screens/chat/upload'
import { instantOf } from '../lib/format'
import { begin, reached } from '../lib/marks'
import { watchNavigation } from './store-marks'
import { watchUnread } from './unread'
import { clearRevealed } from '../screens/chat/reveal'
import { liveWords } from './live-words'
import { frames } from './frame-clock'
import { rememberTrigger } from '../ui/dialogs'
import { activeMode, connectionsOff } from './derive'
import { ctxNow } from './store-hooks'
import { setSetupHidden } from './setup-hidden'
import { closePanel, fileSaved, fileTracker, keepsFull, openPanel } from './side-panel'
import { chatSourceOf, historyActions } from './store-history'
import { attachSeen, lateCards, startLive } from './store-live'
import { NEW_TASK, openChatKey, own, without, isAnswering, composerActions, dropDraft, composerKey, newestChat } from './store-types'
import type { UiState, UiActions, ChatAdds, ChatRun, ChatEntry, QueuedMsg } from './store-types'
import { DEFAULT_DEMO, DEMO_KEY, AMBIENTS, demoSetupHidden, demoSwitches, saveDemo } from './store-demo'
import type { DemoSwitches } from './store-demo'
import { LOCAL, logFailure, isStoppedNote, msgId, chatAddsOf, demoTime, chatSession, initialUi, stashed, withOpen, startedChat, unnamed, hideIds, unhideIds, staleHistories, withAdds, TURN_ID } from './store-helpers'
import { forgetSession, sessionOf, restoreSession, loadSession, writeSession, sessionChanged, followMember, ownFieldsEmpty, afterChatsRead } from './store-session'
import { toastHelpers } from './store-toasts'
import { sidebar, navigation } from './store-navigation'
import { approvalToastKey, approvals } from './store-approvals'
import { shortTitleOf } from './chat-title'
export { skillSlug, skillSlugs, skillBySlug, chatEntries, newestChat, isAnswering, chatAnswering, openAnswering, defaultChatId, openChatKey, toolsScope, openRun, shownPanel } from './store-types'
export type { Page, Pop, Ambient, ActivityFilter, UsageTab, SkillTab, ChatEntry, Toast, ToastTier, QueuedMsg, EditingMsg, LibraryView, ChatHistory, UiState, UiActions, ComposerDraft, AttachedCard } from './store-types'
export { isStoppedNote } from './store-helpers'
export { SESSION_KEY } from './store-session'
export { useLibraryFiles, useDeletedFiles, useAgentState, useAgentData, useCtx } from './store-hooks'

/** Saved switches, keeping only values the app knows. */
const loadDemo = (): DemoSwitches => {
  const d = DEFAULT_DEMO
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DEMO_KEY) ?? '{}')
    if (typeof raw !== 'object' || raw === null) return d
    const r = raw as Record<string, unknown>
    return {
      scenario: SCENARIOS.find(x => x === r.scenario) ?? d.scenario,
      // Earlier versions saved this switch as 'When Ava works' and then 'When agent works'.
      ambient: AMBIENTS.find(x => x === (r.ambient === 'When Ava works' || r.ambient === 'When agent works' ? 'When Inhouse agent works' : r.ambient)) ?? d.ambient,
      animateMark: typeof r.animateMark === 'boolean' ? r.animateMark : d.animateMark,
      viewAs: r.viewAs === 'member' ? 'member' : d.viewAs,
    }
  } catch (e) { console.warn('Inhouse demo: could not read switches.', e); return d }
}
/** Set while the store is made: the restored session gained reload notes, so it is saved once the store exists. */
let saveAfterSetup = false
/** The toast whose Undo is running, so `clearToast()` in an undo closure removes that toast and nothing else. */
let undoing: number | null = null

let saveTimer: ReturnType<typeof setTimeout> | undefined
/** One notice per run of failed saves: it shows again only after a save worked. */
let saveFailed = false
function saveSession() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  try {
    writeSession(sessionOf(useUi.getState()))
    saveFailed = false
  } catch (e) {
    console.warn('Inhouse: could not save the session.', e)
    if (saveFailed) return
    saveFailed = true
    useUi.getState().showToast("Couldn't save your drafts and tasks. Your browser storage is full.", { icon: 'error', tier: 'stays' })
  }
}
/** Reset demo: forget the saved session. The store's fresh state is saved again on its next change. */
function clearSession() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  try { forgetSession() } catch (e) { console.warn('Inhouse: could not clear the saved session.', e) }
}

export const useUi = create<UiState & UiActions>()((set, get) => {
  // The demo's saved switches are the demo's alone. The product starts from the defaults and saves nothing: `scenario`
  // is a placeholder there.
  const demo = demoControls ? loadDemo() : DEFAULT_DEMO
  demoControls?.setDemo({ scenario: demo.scenario, viewAs: demo.viewAs })
  if (demoControls) demoSetupHidden(demo.scenario, false)
  const session = restoreSession(loadSession())
  // The reload note goes into the saved session once, not again on every reload until something else saves.
  saveAfterSetup = !!session.noted

  const { showToast, dismissToast } = toastHelpers(set)
  const clearToast = () => { if (undoing !== null) dismissToast(undoing) }

  agent.onNotice(n => {
    // A sent notice takes the place of its approval's own toast, so an approval shows one toast.
    if (n.type === 'approval.sent') showToast(n.text, { key: approvalToastKey(n.id) })
    // A stale save: the Settings screen follows with what the record is now, in this same toast (key `conflict`).
    else if (n.type === 'error') showToast(n.text, { icon: 'error', ...(n.code === 'conflict' ? { key: 'conflict' } : {}) })
    else showToast(n.text, { icon: 'info' })
  })

  // ---------- runs ----------
  /** One writer for a chat's additions: `extras`/`hidden` when it is open, else its stash entry (see `stashed`). */
  const updateChat = (chatId: string, fn: (c: ChatAdds) => ChatAdds) => set(s => withAdds(s, chatId, fn(chatAddsOf(s, chatId))))
  /** Adds a message, or replaces the one with its id where it stands (a stable id never doubles a message). */
  const addTo = (chatId: string, m: ChatMessage) => updateChat(chatId, c => ({ ...c, extras: upsert(c.extras, m) }))
  /** Rewrites the messages chat `chatId` holds that the agent doesn't have (`queued`). */
  const editQueue = (chatId: string, fn: (list: QueuedMsg[]) => QueuedMsg[]) => set(s => {
    const list = fn(own(s.queued, chatId) ?? [])
    return { queued: list.length ? { ...s.queued, [chatId]: list } : without(s.queued, chatId) }
  })
  /** The agent's socket for each chat's run: one attach per chat at a time. */
  const attached = new Map<string, () => void>()
  const detachRun = (chatId: string) => { attached.get(chatId)?.(); attached.delete(chatId); liveWords.drop(chatId) }
  /** Runs of a chat listed while another of its runs is followed here (an ended one not stored yet, then the live one): followed once that one ends. */
  const laterRuns = new Map<string, { runId: string; chatId: string }[]>()
  /** Tokens of runs that finished, and of runs dropped here while their send was still on its way: what a late send answer needs to know. */
  const ended = new Set<number>()
  /** Which saved files open the side panel by themselves: only a turn a send from this tab asked for (side-panel.ts). */
  const sentFiles = fileTracker((cid, turnId, file) =>
    set(s => {
      const sidePanel = fileSaved(s.sidePanel, { chatId: cid, viewing: s.page === 'chats' && !s.chatList ? openChatKey(s, agent.read()) : null, phone: s.phone, turnId, file })
      return { sidePanel, panelFull: keepsFull(s.sidePanel, sidePanel, s.panelFull) }
    }))
  const cancelledSends = new Set<number>()
  /** The upload of a send that is still putting its files on the server, by the send's token: Stop ends it. */
  const uploadAborts = new Map<number, AbortSet>()
  /** A message's id when it was first shown here (`local-…`) to the stable one the run gave it: Undo of a Regenerate looks it up. */
  const renamed = new Map<string, string>()
  /** The other way: a stable id to the `local-…` one it replaced (`rowKeyOf`). */
  const firstShown = new Map<string, string>()
  const rename_ = (local: string, stable: string) => { renamed.set(local, stable); firstShown.set(stable, firstShown.get(local) ?? local) }
  /** Questions shown here whose send hasn't answered yet, by local id: the run's own `turn.queued` may come first (a socket already attached to the chat's run). */
  const pendingLocal = new Map<string, { cid: string; text: string }>()
  /** A person's message the run showed: it takes the place of the same question still waiting for its send's answer, never a second copy. */
  const adoptLocal = (cid: string, m: ChatMessage): boolean => {
    if (m.role !== 'user') return false
    const hit = [...pendingLocal].find(([, p]) => p.cid === cid && p.text === m.text)
    if (!hit) return false
    const [local] = hit
    pendingLocal.delete(local)
    rename_(local, m.id)
    updateChat(cid, c => ({ ...c, extras: c.extras.some(x => x.id === local) ? c.extras.filter(x => x.id !== m.id).map(x => (x.id === local ? { ...x, id: m.id } : x)) : upsert(c.extras, m) }))
    return true
  }
  const staleThreads = (which: (chatId: string) => boolean) => set(s => ({ history: staleHistories(s.history, which) }))
  const cards = lateCards(id => own(get().runs, id) !== undefined, staleThreads)
  // Inhouse in Slack is one of the tools: turned on or off, a task from there says something else.
  agent.onChanged(['tools'], () => staleThreads(id => own(get().history, id)?.slack !== undefined))
  /** Forgets a chat's run here: its later events are ignored (its token is gone). The agent's run goes on, or is ended by whatever asked. */
  const forgetRun = (chatId: string): ChatRun | undefined => {
    const r = own(get().runs, chatId)
    detachRun(chatId); cards.forget(chatId); laterRuns.delete(chatId)
    set(s => ({ started: unnamed(s.started, chatId) })) // its run.finished never comes here: the title bar stops waiting
    if (r) {
      // A send still on its way: when its answer comes, the turn it made is stopped (nobody is following it).
      if (r.runId === null) cancelledSends.add(r.token)
      set(s => ({ runs: without(s.runs, chatId) }))
    }
    return r
  }
  /** Stops the answer being written now, that turn only: the messages waiting go on. False when nothing was answering. */
  const stopLive = (chatId: string): boolean => {
    const r = own(get().runs, chatId)
    if (!r) return false
    // A send still on its way: it stops the moment its turn is known. A turn waiting on the budget has no live turn: the waiting one is stopped.
    // A turn still starting (no `turn.started` yet: the runner is being placed, or it waits on the budget) is stopped too:
    // the view's starting turn, else the turn the send started before its first event came.
    const v = own(get().views, chatId)
    const asked = r.asked !== null && v && Object.hasOwn(v.turns, r.asked) && v.turns[r.asked].state !== 'queued' && v.turns[r.asked].state !== 'live' ? null : r.asked
    const target = r.turnId ?? v?.starting ?? (v?.budgetWait ? v.queued[0]?.turnId : undefined) ?? asked
    if (target && r.runId !== null && r.sends === 0) { liveWords.stopped(chatId); agent.stop(target).catch(logFailure('could not stop the answer')) }
    else if (r.runId === null || r.sends > 0) { uploadAborts.get(r.token)?.abortAll(); set(s => { const cur = own(s.runs, chatId); return cur ? { runs: { ...s.runs, [chatId]: { ...cur, stopAsked: true } } } : {} }) }
    return true
  }
  const stopChat = stopLive
  /** A chat's run ends for good here (it was deleted, or its question was taken back): what waited in it goes back to the
   *  person's queue, paused, so none is lost, and `note` says the answer stopped (once). The agent cancels its own queue. */
  const parkRun = (chatId: string, note: boolean) => {
    const r = own(get().runs, chatId)
    if (!r) return
    if (r.sent.length) {
      const held = r.sent.map(q => ({ ...q, paused: true as const }))
      set(s => ({ queued: { ...s.queued, [chatId]: [...held, ...(own(s.queued, chatId) ?? [])] } }))
    }
    if (note) updateChat(chatId, c => { const last = c.extras.at(-1); return last && isStoppedNote(last) ? c : { ...c, extras: [...c.extras, { id: msgId(), role: 'event', text: STOPPED_NOTE }] } })
    forgetRun(chatId)
  }
  /** Ends the edit open in the composer: it gets back what it held before (only while that chat is open). */
  const restoreEdit = (focus: boolean) => {
    const e = get().editMsg
    if (!e) return
    set({ editMsg: null })
    if (openChatKey(get(), agent.read()) !== e.chatId) return
    set({ atts: e.saved.atts, replyTo: e.saved.replyTo })
    get().setComposerText(e.saved.text, { focus })
  }
  /** An ask starting in a chat (Regenerate, Retry, a suggestion, the queue) ends an edit open there first (F). */
  const dropEdit = (chatId: string) => { if (get().editMsg?.chatId === chatId) restoreEdit(false) }
  let askSeq = 0
  let keySeq = 0
  /** What a send that didn't come back was sent with, by the id of its failed line: Try again sends the same thing under the same key, so a send that did reach the agent is never asked twice. */
  const failedSends = new Map<string, { key: string; q: string; o: SendOpts }>()
  /** The model each turn sent from here was sent on, by turn id: the run's events don't say which model a waiting one has. */
  const sentModels = new Map<string, string>()
  /** The product's server has a started chat: one started here is marked `made` (saved no more), one from before a reload leaves the list. */
  const made = (id: string, before: boolean) => set(s => ({ started: before ? s.started.filter(x => x.id !== id) : s.started.map(x => (x.id === id ? { ...x, made: true as const } : x)) }))
  /** Started chats whose create failed, by id, and whether each is from before a reload: the next send in one creates it first. */
  const unmade = new Map<string, boolean>()
  /** Tells the agent about a chat the person started. A failure shows the agent's notice (it told the person); the chat stays on screen. */
  const createChat = (c: ChatEntry, before = false) => {
    agent.createChat({ id: c.id, title: c.title }).then(() => { if (!demoControls) made(c.id, before) }, (e: unknown) => { unmade.set(c.id, before); logFailure('the agent could not make the chat')(e) })
  }
  /** A send into a chat the agent never got: it is created again, under the same id, before the file or the message goes. */
  const createAgain = (cid: string) => {
    const before = unmade.get(cid)
    const c = get().started.find(x => x.id === cid)
    if (before === undefined || !c) return
    unmade.delete(cid)
    createChat(c, before)
  }
  // Chats started before a reload: the demo's agent (chats in memory only) learns them again at once. The product saved only
  // those whose create wasn't confirmed: each is created once the chat list is read, unless the list holds it already.
  if (demoControls) session.started?.forEach(c => createChat(c))
  else afterChatsRead(listed => { for (const c of session.started ?? []) if (get().started.some(x => x.id === c.id)) { if (listed.has(c.id)) made(c.id, true); else createChat(c, true) } })

  /** The run reducer and the words about a turn's end load with the first send, not with the page (Today's JS budget). */
  let chat: typeof import('../screens/chat/run') | null = null
  const loadChat = async () => (chat ??= await import('../screens/chat/run'))
  const lib = () => { if (!chat) throw new Error('The chat code is not loaded: a run starts only after loadChat().'); return chat }

  /** What one send carries. */
  interface SendOpts { quote?: string; atts: Attachment[]; model: string | null; replacesRun?: string; priority?: 'now' | 'next' | 'later'; connectionsOff?: string[] }

  /** What a frame changes in the store: the chat's view, its messages and the run's line above the composer. */
  const takeFrame = (cid: string, token: number, f: RunFrame) => {
    const cur = own(get().runs, cid)
    if (cur?.token !== token) return
    reached('first-frame', cid)
    frames.arrived(f.at.ms, Date.now())
    liveWords.stored(cid, f.event) // before the view draws it: a stored part takes its live words' place
    const prev = own(get().views, cid) ?? emptyView()
    const next = lib().reduce(prev, f.event, f.at, f.runId)
    if (next === prev) return
    for (const m of next.messages) if (!prev.messages.includes(m) && !adoptLocal(cid, m)) addTo(cid, m)
    const done = f.event.type === 'run.finished'
    const ev = f.event
    // A file the view didn't have (the view keeps each file once, so a frame seen again changes nothing above).
    if (ev.type === 'file') sentFiles.saved(cid, ev.turnId, { fileId: ev.fileId, name: ev.name, contentType: ev.contentType, bytes: ev.bytes })
    // A deck can open the panel only once its preview is ready: then it does as any other file would have.
    const deck = ev.type === 'file.preview' && ev.pages > 0 ? next.files.find(x => x.fileId === ev.fileId) : undefined
    if (deck && ev.type === 'file.preview') sentFiles.saved(cid, ev.turnId, { fileId: deck.fileId, name: deck.name, contentType: deck.contentType, bytes: deck.bytes, previewPages: ev.pages })
    set(s => {
      const views = { ...s.views, [cid]: next }
      const r = own(s.runs, cid)
      if (!r || r.token !== token) return { views }
      // A send on its way when the run ended keeps the chat's run (its answer names the run to follow next).
      if (done) return { views, runs: r.sends > 0 ? { ...s.runs, [cid]: { ...r, runId: null, turnId: null, sent: [] } } : without(s.runs, cid) }
      // The chips above the composer: turns that wait behind another. Never the starting turn, and never one whose question
      // already shows in the thread (a send that started nothing live, then waited behind the chat's job).
      const shown = new Set([...next.messages, ...chatAddsOf(s, cid).extras].map(m => m.id))
      const sent = next.queued.filter(q => q.turnId !== next.starting && !shown.has(q.messageId))
        .map(q => ({ id: q.turnId, text: q.text, quote: q.quote, atts: q.atts.length ? q.atts : undefined, model: null }))
      return { views, runs: { ...s.runs, [cid]: { ...r, turnId: next.live, sent } } }
    })
    // The stream names a message whose send hasn't answered yet: it waits in the run now, not here as well.
    if (ev.type === 'turn.queued' && ev.source === undefined && !sentModels.has(ev.turnId)) {
      const mine = own(get().queued, cid)?.find(x => x.sending && x.text === ev.text)
      if (mine) editQueue(cid, l => l.filter(x => x !== mine))
    }
    if (done) { ended.add(token); detachRun(cid); cards.runEnded(cid); set(s => ({ started: unnamed(s.started, cid) })) }
    const later = done ? laterRuns.get(cid) : undefined
    if (later) { laterRuns.delete(cid); void followRuns(later).catch(logFailure('could not follow the answer being written')) }
    if (done && demoControls) nameStartedChat(cid)
  }
  /**
   * The demo's short title: a chat started here takes it once an answer ends (the product's agent names the chat and its
   * chat list brings the name). Applied again after a later answer, a short title stays as it is.
   */
  const nameStartedChat = (cid: string) => {
    const c = get().started.find(x => x.id === cid)
    const title = c === undefined ? undefined : shortTitleOf(c.title)
    if (title === undefined || title === c?.title) return
    set(s => ({ started: s.started.map(x => (x.id === cid ? { ...x, title } : x)) }))
  }
  /** Follows a run: a chat's frames go through `takeFrame` from the first (a replay shows what the live stream showed). */
  const follow = (cid: string, token: number, runId: string) => {
    attachSeen(runId)
    detachRun(cid)
    const later = laterRuns.get(cid)
    if (later) laterRuns.set(cid, later.filter(x => x.runId !== runId))
    // The detach is filed first: the replay can end the run inside `attach`, before it has returned.
    let off: (() => void) | null = null
    let over = false
    attached.set(cid, () => { over = true; off?.() })
    off = agent.attach(runId, f => takeFrame(cid, token, f), 0, code => {
      // Refused (not found, not the person's): nothing will come, so the run is dropped here.
      console.warn(`Inhouse: the agent refused the run (${code}).`)
      if (own(get().runs, cid)?.token === token) forgetRun(cid)
    }, frames => { if (own(get().runs, cid)?.token === token) liveWords.take(cid, frames) })
    if (over) off()
  }

  // Answers still being written on the agent's side (the page reloaded, or another tab sent): follow each from its first event.
  // Messages are keyed by id, so what the history already shows isn't added twice. The reload note was about a run that
  // stopped; this one didn't, so its note goes.
  /** Follows each run from its first event, unless its chat isn't one the agent has. One at a time per chat: another waits for the end of the one followed. */
  const followRuns = async (list: readonly { runId: string; chatId: string }[]) => {
    if (list.length) await loadChat()
    // A chat whose history this tab read is one the agent has, whether or not the list's first page holds it (an older
    // chat opened by its link): its run is followed like any other.
    const known = new Set([...agent.allChatIds(), ...Object.keys(get().history)])
    for (const [i, r] of list.entries()) {
      if (!known.has(r.chatId)) continue
      const cur = own(get().runs, r.chatId)
      if (cur) {
        // The list is oldest first: a run it names before the one followed is older, and its rows would land under newer ones.
        const older = list.slice(i).some(x => x.runId === cur.runId)
        const later = laterRuns.get(r.chatId) ?? []
        if (!older && !later.some(x => x.runId === r.runId)) laterRuns.set(r.chatId, [...later, r])
        continue
      }
      const token = ++askSeq
      set(s => ({ runs: { ...s.runs, [r.chatId]: { runId: r.runId, turnId: null, token, sent: [], sends: 0, asked: null } } }))
      updateChat(r.chatId, c => ({ ...c, extras: c.extras.filter(m => !(m.role === 'event' && m.text === RELOAD_NOTE)) }))
      follow(r.chatId, token, r.runId)
    }
  }
  void agent.activeRuns().then(followRuns, logFailure('could not read the answers being written'))
  // Live updates (store-live.ts): runs started elsewhere are followed, and a catch-up reads the active runs again.
  const readActive = startLive(followRuns, id => openChatKey(get(), agent.read()) === id, () => staleThreads(() => true))

  /** The sends of each chat still on their way (a file uploading, the agent not answering yet), as one promise: done once all are. */
  const sendTails = new Map<string, Promise<void>>()
  /** How many sends are on their way for a run, by its token: a run no send is left for, and that the agent never made, is dropped. */
  const onWay = new Map<number, number>()
  /** Sends `q` into chat `cid`, open or not: a new run, or a turn queued in the chat's live run. Synchronous up to and including
   *  adding the person's message (when it starts a run): regenerate() reads it right after calling ask(). */
  const runAsk = (cid: string, q: string, o: SendOpts & { key?: string; failedLine?: string }): Promise<void> => {
    const before = sendTails.get(cid)
    const sent = postAsk(cid, q, o, before)
    const settled = () => undefined
    const tail = Promise.all([before, sent.then(settled, settled)]).then(settled)
    sendTails.set(cid, tail)
    void tail.then(() => { if (sendTails.get(cid) === tail) sendTails.delete(cid) })
    return sent
  }
  /** One send. `before`: the chat's sends made earlier; this one goes after them (one sent to go now waits for nothing). */
  const postAsk = async (cid: string, q: string, o: SendOpts & { key?: string; failedLine?: string }, before: Promise<void> | undefined) => {
    begin('send', ['send-ack', 'first-frame', 'badge-live', 'first-words', 'last-word'], cid)
    dropEdit(cid)
    const existing = own(get().runs, cid)
    // A run that is only ending (its turns are over, the runner is releasing it) isn't answering: this send is a new
    // question, shown in the thread at once, not a message that waits behind an answer.
    const busy = existing !== undefined && isAnswering(existing, own(get().views, cid))
    const token = existing?.token ?? ++askSeq
    const mode = activeMode(agent.read(), agent.getSnapshot().settings, o.model)
    const at = () => instantOf(demoTime().getTime())
    const priority = o.priority ?? (busy ? 'now' : 'next')
    // One key per send action (never per text: two identical quick sends are two turns); a retry of a failed send brings its own.
    const key = o.key ?? `k${chatSession}${(++keySeq).toString(36)}`
    // This chat's tools switched off as the message is sent: its turn neither lists nor calls them. A retry sends the
    // first try's list under its key, whatever the switches say now (another list is another payload).
    const off = o.connectionsOff ?? connectionsOff(ctxNow(), get().toolOff[cid] ?? {})
    const local = `${LOCAL}${key}`
    if (o.failedLine) { const gone = o.failedLine; updateChat(cid, c => ({ ...c, extras: c.extras.filter(m => m.id !== gone) })) }
    // Over a running answer the message waits above the composer, and is saved, until the agent has it: its words are never
    // only in a send on its way. Named by the send's key, so sent again after a failure it is the same send.
    const waits = before !== undefined && priority !== 'now'
    const chip = (as: Pick<QueuedMsg, 'paused' | 'sending'>): QueuedMsg => ({ id: local, text: q, quote: o.quote, atts: o.atts.length ? o.atts : undefined, model: mode?.id ?? o.model, ...as })
    const setChip = (as: Pick<QueuedMsg, 'paused' | 'sending'>) => editQueue(cid, l => l.map(x => (x.id === local ? chip(as) : x)))
    const dropChip = () => editQueue(cid, l => l.filter(x => x.id !== local))
    const hasChip = () => own(get().queued, cid)?.some(x => x.id === local) === true
    if (hasChip()) dropChip()
    if (busy) editQueue(cid, l => [...l, chip(waits ? {} : { sending: true })])
    // Words about a send that didn't go: the agent's notice told the person too, so this is the chat's own line.
    const failed = (text: string, retry = true) => {
      if (busy) {
        // The run's stream named it meanwhile (`takeFrame`): the agent has the message, only the send's answer was lost.
        if (!hasChip()) return
        setChip({ paused: true })
      }
      failedSends.set(`${local}.f`, { key, q, o: { quote: o.quote, atts: o.atts, model: o.model, replacesRun: o.replacesRun, priority, connectionsOff: off } })
      addTo(cid, { id: `${local}.f`, role: 'agent', trace: '', at: at(), part: { type: 'error', text, retryQuestion: retry ? q : '' } })
    }
    if (!mode) { set(s => ({ started: unnamed(s.started, cid) })); failed(NO_MODEL_TEXT); return }
    if (!existing) set(s => ({ runs: { ...s.runs, [cid]: { runId: null, turnId: null, token, sent: [], sends: 0, asked: null } } }))
    if (!busy) { addTo(cid, { id: local, role: 'user', text: q, quote: o.quote, atts: o.atts.length ? o.atts : undefined, at: at() }); pendingLocal.set(local, { cid, text: q }) }
    /** Counts this send on its run while it is on its way (a run that ends meanwhile keeps the chat answering). */
    const sending = (d: 1 | -1) => set(s => { const cur = own(s.runs, cid); return cur?.token === token ? { runs: { ...s.runs, [cid]: { ...cur, sends: Math.max(0, cur.sends + d) } } } : {} })
    if (existing && !busy) sending(1)
    let counted = existing !== undefined && !busy
    const uncount = () => { if (counted) { counted = false; sending(-1) } }
    onWay.set(token, (onWay.get(token) ?? 0) + 1)
    /** After a send that didn't go: its run is dropped when the agent has none (never made, or ended meanwhile) and no other send is on its way for it, so nothing stays "answering". */
    const dropUnsent = () => {
      uncount()
      pendingLocal.delete(local)
      const cur = own(get().runs, cid)
      if (cur?.token !== token) return
      if (cur.runId === null && onWay.get(token) === 1) { forgetRun(cid); cancelledSends.delete(token) }
      // A Stop pressed while this send was on its way was meant for it, not for the one waiting behind it.
      else if (cur.stopAsked && priority !== 'now') set(s => ({ runs: { ...s.runs, [cid]: { ...cur, stopAsked: undefined } } }))
    }
    // The real client keeps a file on the server before the message names it (route 39, which needs the chat to exist: its save
    // goes first). The demo names a made-up id and keeps nothing.
    const showAtts = (list: Attachment[]) => { if (!busy) updateChat(cid, c => ({ ...c, extras: c.extras.map(m => (m.id === local && m.role === 'user' ? { ...m, atts: list.length ? list : undefined } : m)) })) }
    try {
      if (waits) {
        await before
        // Taken back while it waited (Remove, Edit, Send now).
        if (busy && !hasChip()) { dropUnsent(); return }
        // Its chat was deleted meanwhile: nobody would follow its answer.
        if (own(get().runs, cid)?.token !== token && !ended.has(token)) { if (busy) setChip({ paused: true }); dropUnsent(); return }
        if (busy) setChip({ sending: true })
      }
      createAgain(cid)
      const lib0 = await loadChat()
      const { refOf, rememberAttachments } = lib0
      let refs: { fileId: string; name: string }[] | undefined
      if (agent.uploadsFiles() && o.atts.length) {
        const asked = o.atts
        if (asked.some(a => a.pending !== undefined)) showAtts(asked.map(a => (a.pending === undefined ? a : { ...a, meta: 'Uploading…' })))
        const set0 = uploadAborts.get(token) ?? new lib0.AbortSet()
        uploadAborts.set(token, set0)
        const ctl = set0.add()
        let at: Awaited<ReturnType<typeof lib0.attemptUpload>>
        try {
          at = await lib0.attemptUpload(asked, { fileOf: heldFile, upload: (f, signal) => agent.uploadFile(cid, f, signal), signal: ctl.signal }, dropFile)
        } finally { set0.remove(ctl); if (!set0.size) uploadAborts.delete(token) }
        o = { ...o, atts: at.atts }
        showAtts(at.atts)
        if (at.kind === 'cancelled') throw new lib0.UploadStopped()
        if (at.kind === 'failed') throw at.error
        if (at.kind === 'refused') {
          // The message doesn't go without the files the person chose: the reasons say what to change, and Try again sends the rest.
          dropUnsent()
          failed(at.text)
          return
        }
        refs = at.refs
      }
      rememberAttachments(o.atts)
      const sending = sentFiles.sending(cid)
      let result: Awaited<ReturnType<typeof agent.send>>
      try {
        result = await agent.send(cid, {
          clientTurnKey: key, text: q, ...(o.quote !== undefined ? { quote: o.quote } : {}), priority, model: mode.id,
          ...(o.replacesRun !== undefined ? { replacesRun: o.replacesRun } : {}), ...(refs ? (refs.length ? { attachments: refs } : {}) : o.atts.length ? { attachments: o.atts.map(refOf) } : {}),
          ...(off.length ? { connectionsOff: off } : {}),
        })
        reached('send-ack', cid)
        sending.answered(result.turnId)
        sentModels.set(result.turnId, mode.id)
      } finally {
        sending.done()
      }
      failedSends.delete(`${local}.f`)
      if (hasChip()) dropChip()
      // The person's message takes its stable id, so the run's own events upsert it instead of adding it again.
      // If the run's own `turn.queued` already put it in (the socket was attached to that run), the local copy just goes.
      const rename = () => {
        pendingLocal.delete(local)
        if (busy) return
        rename_(local, result.messageId)
        updateChat(cid, c => ({ ...c, extras: c.extras.some(m => m.id === result.messageId) ? c.extras.filter(m => m.id !== local) : c.extras.map(m => (m.id === local ? { ...m, id: result.messageId } : m)) }))
      }
      const run = own(get().runs, cid)
      if (!run) {
        // The chat or the run was dropped while the send was on its way: what it started is stopped, as nobody follows it.
        if (cancelledSends.delete(token)) { agent.stop(result.turnId).catch(logFailure('could not stop the answer')); return }
        if (!ended.has(token)) return
        // The run ended before the send came back, so the agent started a new run for it: follow that one from its first event.
        rename()
        const next = ++askSeq
        set(s => ({ runs: { ...s.runs, [cid]: { runId: result.runId, turnId: null, token: next, sent: [], sends: 0, asked: result.turnId } } }))
        follow(cid, next, result.runId)
        return
      }
      if (run.token !== token) { return }
      rename()
      const asked = busy && run.runId !== null ? {} : { asked: result.turnId }
      if (run.runId !== result.runId) {
        set(s => { const cur = own(s.runs, cid); return cur?.token === token ? { runs: { ...s.runs, [cid]: { ...cur, runId: result.runId, ...asked } } } : {} })
        follow(cid, token, result.runId)
      } else if (!busy) set(s => { const cur = own(s.runs, cid); return cur?.token === token ? { runs: { ...s.runs, [cid]: { ...cur, ...asked } } } : {} })
      uncount()
      if (own(get().runs, cid)?.stopAsked) {
        set(s => { const cur = own(s.runs, cid); return cur?.token === token ? { runs: { ...s.runs, [cid]: { ...cur, stopAsked: undefined } } } : {} })
        agent.stop(result.turnId).catch(logFailure('could not stop the answer'))
      }
    } catch (e) {
      // A refusal by the agent is final; one that only says it couldn't be reached is worth asking again with the same key.
      console.warn('Inhouse: the agent did not take the message.', e)
      if (e instanceof AgentError && e.reason === REASON.sessionDamaged) set(s => ({ views: { ...s.views, [cid]: { ...(own(s.views, cid) ?? emptyView()), damaged: true } } }))
      dropUnsent()
      if (o.key !== undefined && e instanceof AgentError && e.reason === REASON.keyReused) {
        // Sent again under its key, though not word for word (it goes now, or a reload left its quote behind), and refused for
        // that: the agent took it the first time. Its turn is in the run's stream or in the stored thread.
        if (busy) dropChip(); else updateChat(cid, c => ({ ...c, extras: c.extras.filter(m => m.id !== local) }))
        if (!own(get().runs, cid)) staleThreads(id => id === cid)
        readActive()
        return
      }
      failed(chat && e instanceof chat.UploadStopped ? chat.UPLOAD_STOPPED : e instanceof AgentError && chat ? chat.sendFailureText(e) : RUN_FAILED,
        !(e instanceof AgentError && chat && !chat.sendRetryable(e)))
    } finally {
      const left = onWay.get(token)! - 1
      if (left > 0) onWay.set(token, left); else onWay.delete(token)
    }
  }

  return {
    ...initialUi(),
    ...demo,
    ...session.ui,
    ...sidebar(set, get),

    patch: p => set(p),
    ...composerActions(set),
    ...navigation(set),
    showToast,
    dismissToast,
    runToastUndo: id => {
      const t = get().toasts.find(x => x.id === id)
      if (!t?.undo) return
      undoing = id
      // No catch: an undo that throws is a bug to see, and the toast still goes.
      try { t.undo() } finally { undoing = null; dismissToast(id) }
    },
    clearToast,
    openSidePanel: (chatId, file) => set(s => {
      const sidePanel = openPanel(s.sidePanel, chatId, file)
      return { sidePanel, panelFull: keepsFull(s.sidePanel, sidePanel, s.panelFull) }
    }),
    closeSidePanel: () => set(s => ({ sidePanel: closePanel(s.sidePanel), panelFull: false })),
    setPanelFull: full => set({ panelFull: full }),
    openTrace: id => { rememberTrigger(); set({ traceId: id }) },
    // Leaving a chat never stops its answer: the run keeps writing to that chat.
    newChat: (prefill = '') => {
      set(s => ({
        page: 'chats', chatList: false, openId: null, pop: null, sideOpen: false, stash: stashed(s), fresh: true, extras: [], hidden: {}, replyTo: null, modelSel: null, toolOff: without(s.toolOff, ''),
        // What was left in New Task comes back with its composer (the swap below), or is still there when it is the open one.
        ...(prefill === '' && composerKey(s) === NEW_TASK ? {} : { chatDraft: prefill, atts: [] }),
      }))
    },
    openChat: id => {
      // Its stored page is read (or found kept) in this same change, so the first frame is the rows or the skeleton, never empty.
      if (chatSourceOf(id) !== 'fresh') get().loadHistory(id)
      // The chat that is already open (a sidebar row, a Library source link): just show it, by its id from now on (it may
      // have been "the newest chat", and a scenario switch can't move it). Its draft, reply, files and a running answer stay.
      if (openChatKey(get(), agent.read()) === id) { set({ page: 'chats', chatList: false, openId: null, pop: null, sideOpen: false, chatId: id }); return }
      set(u => ({ page: 'chats', chatList: false, openId: null, pop: null, sideOpen: false, ...withOpen(u, id), replyTo: null, chatDraft: '' }))
    },
    openChatList: () => set({ page: 'chats', chatList: true, openId: null, pop: null, sideOpen: false }),

    // Synchronous up to and including adding the person's message: regenerate() reads it right after calling.
    ask: async (question, askOpts = {}) => {
      const q = question.trim()
      if (!q) return
      // An edit open in this chat ends first: the composer gets back what it held before it (F).
      const s0 = get()
      const here = s0.page === 'chats' && !s0.chatList ? openChatKey(s0, agent.read()) : null
      if (here !== null) dropEdit(here)
      // Only the composer's own Send takes its quote and files and clears it (while editing, that Send is sendEdit).
      const fromComposer = askOpts.fromComposer === true
      // A question from Today, a tool page or the list of chats starts a chat of its own.
      const before = get()
      if (before.page !== 'chats' || before.chatList) {
        get().newChat()
        // The mode and the tools picked in the composer go with the question, though a new chat starts from the defaults.
        set({ modelSel: before.modelSel, toolOff: before.toolOff })
      }
      // The first question gives a new chat its id, its place in Recent chats and See all, and the next chat's tool
      // switches. The agent is told without waiting, so the question shows at once.
      let chatId = openChatKey(get(), agent.read())
      if (chatId === null) {
        const chat = startedChat(q)
        createChat(chat)
        set(s => ({ fresh: false, chatId: chat.id, started: [chat, ...s.started], toolOff: s.toolOff[''] ? { ...without(s.toolOff, ''), [chat.id]: s.toolOff[''] } : s.toolOff }))
        chatId = chat.id
      }
      // The files come from the composer the question was asked in (Today's, when it starts a chat).
      const { replyTo, modelSel } = get()
      set(s => ({
        page: 'chats', openId: null, pop: null, sideOpen: false,
        // Only the composer the question came from is cleared: asking in a chat leaves Today's draft alone.
        ...(fromComposer ? {
          replyTo: null, atts: [], chatDraft: '',
          ...(before.page === 'today' ? { todayDraft: '', todayAbout: null } : {}),
          drafts: dropDraft(s.drafts, composerKey(before)),
        } : {}),
      }))
      const quote = fromComposer ? replyTo ?? askOpts.quote : askOpts.quote
      return runAsk(chatId, q, { quote, atts: fromComposer ? before.atts : askOpts.atts ?? [], model: modelSel, replacesRun: askOpts.replacesRun })
    },
    retryAnswer: (lineId, trace, question) => {
      const cid = openChatKey(get(), agent.read())
      if (cid === null) return
      const failed = failedSends.get(lineId)
      if (failed) { void runAsk(cid, failed.q, { ...failed.o, key: failed.key, failedLine: lineId }); return }
      const t = own(own(get().views, cid)?.turns ?? {}, trace)
      // A turn this page never saw (a reload since): its question's quote and files are in the stored thread.
      const stored = own(get().history, cid)?.messages.find(m => m.id === `${trace}.u`)
      const asked = t ?? (stored?.role === 'user' ? stored : undefined)
      void get().ask(question, { replacesRun: t?.runId || undefined, quote: asked?.quote, atts: asked?.atts })
    },
    stopRun: chatId => {
      const id = chatId ?? openChatKey(get(), agent.read())
      if (id !== null) stopChat(id)
    },
    queueMessage: () => {
      const s = get()
      const cid = openChatKey(s, agent.read())
      const text = s.chatDraft.trim()
      if (cid === null || !own(s.runs, cid) || !text) return
      const item = { text, quote: s.replyTo ?? undefined, atts: s.atts, model: s.modelSel }
      set(u => ({ chatDraft: '', atts: [], replyTo: null, drafts: dropDraft(u.drafts, cid) }))
      // It shows above the composer until the answer ends: held here until the agent has it, then in the agent's own queue.
      void runAsk(cid, item.text, { quote: item.quote, atts: item.atts, model: item.model, priority: 'next' })
    },
    rowKeyOf: id => firstShown.get(id) ?? id,
    unqueue: id => {
      const cid = openChatKey(get(), agent.read())
      if (cid === null) return undefined
      // A turn the agent holds in its queue: cancelled there.
      const waiting = own(get().runs, cid)?.sent.find(x => x.id === id)
      if (waiting) {
        agent.stop(id).catch(logFailure('could not take the message out of the queue'))
        return waiting
      }
      const item = own(get().queued, cid)?.find(x => x.id === id)
      if (!item || item.sending) return undefined
      editQueue(cid, l => l.filter(x => x.id !== id))
      // The line about its failed send goes with it.
      if (failedSends.delete(`${id}.f`)) updateChat(cid, c => ({ ...c, extras: c.extras.filter(m => m.id !== `${id}.f`) }))
      return item
    },
    sendQueuedNow: id => {
      const cid = openChatKey(get(), agent.read())
      const failed = failedSends.get(`${id}.f`)
      const item = get().unqueue(id)
      if (cid === null || !item) return
      // One whose send failed goes again under its key, with what it was sent with: if the agent did take it, it isn't asked twice.
      const key = item.paused && id.startsWith(LOCAL) ? id.slice(LOCAL.length) : undefined
      // On the model it was queued with; one this tab didn't send, on the composer's pick.
      const model = item.model ?? sentModels.get(id) ?? get().modelSel
      // Send now ends what is running (E) and goes next in the same run; with nothing answering it is simply asked.
      void runAsk(cid, item.text, { ...failed?.o, ...(key === undefined ? {} : { key }), quote: item.quote, atts: item.atts ?? [], model, priority: own(get().runs, cid) ? 'now' : 'next' })
    },
    startEdit: (m, hide) => {
      const s = get()
      const cid = openChatKey(s, agent.read())
      if (cid === null) throw new Error('startEdit: no chat is open.')
      // Editing another question keeps what the composer held before the first edit.
      const saved = s.editMsg?.chatId === cid ? s.editMsg.saved : { text: s.chatDraft, atts: s.atts, replyTo: s.replyTo }
      set({ editMsg: { chatId: cid, id: m.id, hide, saved }, replyTo: m.quote ?? null, atts: m.atts ?? [] })
      get().setComposerText(m.text, { focus: true })
    },
    cancelEdit: () => restoreEdit(true),
    sendEdit: () => {
      const s = get()
      const e = s.editMsg
      const text = s.chatDraft.trim()
      if (!e || !text || openChatKey(s, agent.read()) !== e.chatId) return
      const question = { text, quote: s.replyTo ?? undefined, atts: s.atts }
      // The composer gets back what it held before; regenerate() lends the edited question its own quote and files.
      set({ editMsg: null, chatDraft: e.saved.text, atts: e.saved.atts, replyTo: e.saved.replyTo })
      get().regenerate(e.hide, question)
    },
    deleteMessages: (chatId, ids) => {
      updateChat(chatId, c => ({ ...c, hidden: hideIds(c.hidden, ids) }))
      // Undo finds the chat wherever it is now: open, or filed away because the person moved on.
      showToast('Message deleted', { icon: 'delete', undo: () => updateChat(chatId, c => ({ ...c, hidden: unhideIds(c.hidden, ids) })) })
    },

    ...approvals(set, { showToast, dismissToast }),
    ...demoSwitches(set, get),
    resetDemo: () => {
      // Every answer stops: the runs go with the state, so their late events find no token.
      for (const id of Object.keys(get().runs)) forgetRun(id)
      // Answers already revealed are forgotten with the chats, so an id reused after the reset reveals again.
      clearRevealed(); liveWords.clear()
      demoControls?.reset()
      clearSession()
      // The scenario goes back to its default with everything else; the dot sweep and mark animation stay.
      const { ambient, animateMark } = get()
      const d = { ...DEFAULT_DEMO, ambient, animateMark }
      demoControls?.setDemo({ scenario: d.scenario, viewAs: d.viewAs })
      // Hide setup is a change like any other: Reset demo shows the checklist again.
      if (demoControls) setSetupHidden(agent.read().meta.currentUser.id, false)
      if (demoControls) saveDemo(d)
      set({ ...initialUi(), ...d, phone: get().phone, demoOpen: get().demoOpen })
      // The brand and channels came from the override at load, so a reload is what drops them.
      if (demoControls?.dataOverrideActive) location.reload()
    },

    setAside: (id, reason) => {
      agent.setAside(id, reason).catch(logFailure('could not set the problem aside'))
      const text = { snoozed: 'Snoozed until tomorrow', dismissed: 'Dismissed for today.', declined: 'Not sent. The draft is out of Approvals.', done: "Done. It won't come back." }[reason]
      showToast(text, { icon: reason === 'snoozed' ? 'snooze' : 'check_circle', undo: () => { agent.setAside(id, null).catch(logFailure('could not bring the problem back')) } })
    },
    openSettingsMenu: tab => { get().openSettings(tab); set({ setMenu: true }) },
    // ---------- managing chats ----------
    renameChat: (id, title) => {
      const t = title.trim().replace(/\s+/g, ' ')
      const own = [...get().started, ...agent.read().chat.chats].find(c => c.id === id)?.title
      if (!t || t === (agent.getSnapshot().chatTitles[id] ?? own)) return
      set(s => ({ started: unnamed(s.started, id) })); agent.renameChat(id, t === own ? null : t).catch(logFailure('could not rename the chat'))
    },
    pinChat: (id, pinned) => {
      agent.pinChat(id, pinned).catch(logFailure('could not pin the chat'))
      showToast(pinned ? 'Task pinned' : 'Task unpinned', { icon: 'keep' })
    },
    openModelMenu: () => set(s => ({ modelMenuAsk: s.modelMenuAsk + 1 })),
    followActiveRuns: readActive,
    ...historyActions(set, get, { followRuns, loadChat }),
    resetSession: chatId => {
      agent.resetSession(chatId).then(() => {
        set(s => { const v = own(s.views, chatId); return v ? { views: { ...s.views, [chatId]: { ...v, damaged: false, notice: null } } } : {} })
        showToast('Ready for a fresh start. Your messages are still here.', { icon: 'refresh' })
      }, logFailure('could not start the chat fresh'))
    },
    copyChatLink: id => {
      const url = `${location.origin}${location.pathname}#/chats/${encodeURIComponent(id)}`
      const failed = () => showToast("Couldn't copy the link.", { icon: 'error' })
      if (!navigator.clipboard) { failed(); return }
      navigator.clipboard.writeText(url).then(() => showToast('Link copied', { icon: 'link' }), e => { console.warn('Inhouse: could not copy the link.', e); failed() })
    },
    deleteChats: ids => {
      if (!ids.length) return
      const s = get()
      const data = agent.read()
      const openId = s.page === 'chats' && !s.chatList ? openChatKey(s, data) : null
      // A second delete while the first toast is still up joins it (same key, replaced in place), so one Undo brings back both.
      const earlier = lastChatDelete && s.toasts.some(t => t.key === CHAT_DELETE && t.undo === lastChatDelete?.undo) ? lastChatDelete : null
      // Every deleted chat that is answering, open or not, stops, and says so (Undo brings it back with the note).
      // The agent cancels what waits in them and stops what answers; here their runs are forgotten.
      for (const id of ids) { stopLive(id); parkRun(id, true) }
      agent.deleteChats(ids).catch(logFailure('could not delete the chats'))
      // The open chat was deleted: move to the newest chat left (or a new chat), and remember both for Undo.
      // A second delete keeps the first `from`, so Undo goes back to the chat the person was really on.
      let moved = earlier?.moved ?? null
      if (openId && ids.includes(openId)) {
        const next = newestChat(data, s.started, agent.getSnapshot())
        replaceNextEntry = true
        if (next) get().openChat(next.id); else get().newChat()
        moved = { from: earlier?.moved && earlier.moved.to === openId ? earlier.moved.from : openId, to: next?.id ?? null }
      }
      const all = [...(earlier?.ids ?? []), ...ids]
      const undo = () => {
        agent.restoreChats(all).catch(logFailure('could not restore the chats'))
        // Undo goes back to the deleted chat only if the person is still where the delete moved them.
        const u = get()
        const here = u.page === 'chats' && !u.chatList && (moved?.to === null ? u.fresh : !u.fresh && u.chatId === moved?.to)
        if (moved && here) get().openChat(moved.from)
      }
      lastChatDelete = { ids: all, moved, undo }
      showToast(`Deleted ${all.length} ${all.length === 1 ? 'task' : 'tasks'}`, { icon: 'delete', undo, key: CHAT_DELETE })
    },

    // ---------- conversation ----------
    regenerate: (hideIdList, question) => {
      const open = openChatKey(get(), agent.read())
      if (open === null) throw new Error('regenerate: no chat is open.')
      // An edit open here ends first, so the composer kept below is the one from before it (F).
      dropEdit(open)
      const s0 = get()
      const chatId = open
      // The run that wrote the old answer, so the agent updates what it made (a routine, a skill) instead of adding one.
      const replaces = s0.extras.find(m => m.role === 'agent' && hideIdList.includes(m.id) && TURN_ID.test(m.trace))
      // The run that wrote it, when this page saw it (a run id, which is all the agent takes); after a reload nothing here knows it, so none is sent.
      const replacesRun = replaces?.role === 'agent' ? own(s0.views, chatId)?.turns[replaces.trace]?.runId || undefined : undefined
      // The routine the replaced run made, if it still stands: if the new answer makes none, the agent deletes it, and Undo
      // brings it back (one the person had deleted already stays deleted). Only that run's: a later turn's routine is
      // hidden with the tail but stays live, so the person can delete it themselves, and Undo mustn't bring that back.
      const was = agent.getSnapshot().routinesDeleted
      const routines = s0.extras.flatMap(m => (m.role === 'agent' && replacesRun !== undefined && replaces?.role === 'agent' && m.trace === replaces.trace && hideIdList.includes(m.id) && m.part.type === 'routine' && !was[m.part.routine.id] ? [m.part.routine.id] : []))
      // The question goes with its own quote and files; the composer's draft stays as it is.
      set(s => ({ hidden: hideIds(s.hidden, hideIdList) }))
      void get().ask(question.text, { replacesRun, quote: question.quote, atts: question.atts })
      // ask() has added the question before its first await: it is the newest message of the open chat.
      const askedFirst = get().extras.at(-1)?.id
      // Undo brings the old turn back and drops the new question with whatever it answered so far, wherever the chat is now.
      const undo = () => {
        const deleted = agent.getSnapshot().routinesDeleted
        for (const id of routines) if (deleted[id]) agent.restoreRoutine(id).catch(logFailure('could not restore the routine'))
        const u = get()
        const now = openChatKey(u, agent.read()) === chatId ? u.extras : own(u.stash, chatId)?.extras ?? []
        // The question may have taken its stable id since it was asked.
        const asked = askedFirst === undefined ? undefined : renamed.get(askedFirst) ?? askedFirst
        const at = now.findIndex(m => m.id === asked)
        // Still answering it (no newer question): stop that run. The dropped turn needs no stopped note.
        if (at >= 0 && !now.some((m, j) => j > at && m.role === 'user') && stopLive(chatId)) parkRun(chatId, false)
        updateChat(chatId, c => {
          const i = c.extras.findIndex(m => m.id === asked)
          if (i < 0) return { ...c, hidden: unhideIds(c.hidden, hideIdList) }
          const end = c.extras.findIndex((m, j) => j > i && m.role === 'user')
          return { extras: [...c.extras.slice(0, i), ...(end < 0 ? [] : c.extras.slice(end))], hidden: unhideIds(c.hidden, hideIdList) }
        })
      }
      showToast('Asking again', { icon: 'refresh', undo })
    },
    rateAnswer: (id, rating) => {
      const feedback = { ...get().feedback }
      if (feedback[id] === rating) delete feedback[id]; else feedback[id] = rating
      set({ feedback })
    },
    keepQuestionSteps: (id, steps) => {
      const { [id]: _, ...rest } = get().questionSteps
      set({ questionSteps: steps.length === 0 ? rest : { ...rest, [id]: steps } })
    },
  }
})

let replaceNextEntry = false
/** True once after deleting the open chat: the move to the next chat replaces the history entry, so Back skips the deleted chat. */
export const takeReplaceEntry = (): boolean => { const r = replaceNextEntry; replaceNextEntry = false; return r }

/** The key of the chat delete toast: a second delete replaces it, joined. */
const CHAT_DELETE = 'chat-delete'
/** The last chat delete and its Undo, so the next delete can join it while its toast is still showing. */
let lastChatDelete: { ids: string[]; moved: { from: string; to: string | null } | null; undo: () => void } | null = null

// ---------- composer drafts (PR 4): swap drafts when the open composer changes ----------
// Runs on every navigation (actions, the hash route, Back): files the composer that closed and opens the next one's.
useUi.subscribe((s, prev) => {
  const from = composerKey(prev)
  const to = composerKey(s)
  if (from === to) return
  // Editing is per chat (F): leaving the chat ends an open edit, and its draft is what the composer held before it.
  const edit = prev.editMsg !== null && prev.editMsg.chatId === from ? prev.editMsg.saved : null
  const left = edit ?? { text: prev.chatDraft, atts: prev.atts }
  // A change that also replaced `drafts` (Reset demo) has already set them: don't file the old composer back in.
  let drafts = s.drafts === prev.drafts && from !== null ? { ...s.drafts, [from]: { text: from === 'today' ? '' : left.text, atts: left.atts } } : s.drafts
  if (from !== null && !drafts[from]?.text && !drafts[from]?.atts.length) drafts = dropDraft(drafts, from)
  // A prefill (newChat) takes the place of what was left in New Task.
  const prefilled = to === NEW_TASK && s.chatDraft !== ''
  const next = to === null || prefilled ? undefined : own(drafts, to)
  useUi.setState({
    // The quote goes back to the one from before the edit too, unless the change set its own. Only off a chat (Today,
    // the chat list, another page): a quote never follows a person into another chat or a new one, so there it's dropped.
    ...(edit && s.editMsg === prev.editMsg ? { editMsg: null, ...(s.replyTo === prev.replyTo ? { replyTo: s.page === 'chats' && !s.chatList ? null : edit.replyTo } : {}) } : {}),
    drafts: dropDraft(drafts, to),
    atts: next?.atts ?? [],
    // Today keeps its text in todayDraft.
    ...(to !== null && to !== 'today' && !prefilled ? { chatDraft: next?.text ?? '' } : {}),
  })
})
// ---------- end composer drafts ----------

// Leaving Settings forgets that its phone menu was showing, so a link back opens the page.
useUi.subscribe((s, prev) => { if (s.page !== prev.page && s.page !== 'settings' && s.setMenu) useUi.setState({ setMenu: false }) })

watchNavigation(useUi.subscribe)
watchUnread(useUi.subscribe, useUi.getState)

/** History state of a phone Settings page whose previous entry is the Settings menu. */
export const FROM_SETTINGS_MENU = { fromSettingsMenu: true }
/** The phone Settings page's Back to the menu: back in history when the menu is the previous entry, else the menu is shown (a new entry). */
export function backToSettingsMenu() {
  if ((history.state as typeof FROM_SETTINGS_MENU | null)?.fromSettingsMenu) history.back()
  else useUi.getState().patch({ setMenu: true })
}

// ---------- phase 1 memory: save on change and on pagehide ----------
useUi.subscribe((s, prev) => {
  if (!sessionChanged(s, prev)) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveSession, 300)
})
window.addEventListener('pagehide', () => { if (saveTimer !== undefined) saveSession() })
if (saveAfterSetup) saveSession()
// The product's saved session is the signed-in member's: another member's goes, with what it put in this tab.
if (!demoControls) followMember(() => { clearTimeout(saveTimer); saveTimer = undefined; useUi.setState(ownFieldsEmpty()) })
// Two tabs share one saved session: the last one to save wins. (The agent's own state syncs between tabs; this doesn't.)
