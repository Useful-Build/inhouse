// Chats: the thread (one card per answer), hover actions under each answer and your own messages, the "···" menu,
// long messages that fold, Retry on a stopped answer, the time and model markers, Jump to latest, the queued messages and
// the ask box. Scrolling is Message Scroller's (src/ui/agent/thread.tsx).
import { Fragment, Suspense, lazy, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { agent, demo } from '../agent'
import { showLocalAnswerControls, showSendToChannel } from '../lib/product-flow'
import { painted } from '../lib/marks'
import { traceOf, useTraces } from './chat/traces'
import { CONNECTION_TEXT, NOTICE_TEXT, chatSource } from './chat/notes'
import type { ChatMessage, MessagePart } from '../agent/types'
import { Composer, PHONE_QUERY, type ComposerFlex } from '../components/Composer'
import { chatTools, draftView, emptyToolsNote, toolDetail, workInLine } from '../state/derive'
import { newTaskIdeas } from '../state/new-task-ideas'
import type { PickCard } from '../../shared/contract/picks'
import { todaySamples } from '../state/today'
import { cn } from '@/lib/utils'
import { useChunk } from '@/lib/lazy-route'
import { isStoppedNote, openAnswering, openChatKey, openRun, shownPanel, useCtx, useUi } from '../state/store'
import { PanelSlot } from '../shell/panel-slot'
import { panelKindOf } from '../state/side-panel'
import { waitsToMoveOn } from '../state/chat-known'
import type { QueuedMsg } from '../state/store'
import { Confirm, TAP } from '../ui/fields'
import { AskedHere, useFromSlack } from './chat/from-slack'
import { AttachmentChip, Button, Icon, IconButton, MenuItem, StageTag } from '../ui'
import { PromptBentoSlot } from '../ui/chat'
import { NewTaskBelow, NewTaskHead, NoLineYet, dockBox, dockColumn, threadColumn } from './chat/new-task'
import type { FanHeld } from './chat/fan-words'
import { fanChunk } from './chat/fan-chunk'
import { FanSlots } from './chat/fan-slots'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AgentPart, ApprovalCard } from './chat/Parts'
import { StatusLine } from './chat/LiveSteps'
import { spokenStatus, stepLater } from './chat/step-data'
import { answerText, askedAgain, mayBeAnswer, rowNotesOf, turnLayout, turnSlots, workedMsOf, type Folds } from './chat/bubbles'
import { threadRowKeys } from './chat/row-keys'
import { cardFoldOf, cardWaitOf, useCardFolds, useRecheckOpenCards } from './chat/card-fold'
import { composerWait, useCarryOn } from './chat/carry-on'
import { taskAnchorOf, taskStart } from './chat/task-clock'
import type { FoldTarget } from '../ui/agent/fold-hold'
import { SourcesRow, StepsLine } from './chat/Steps'
import { useOpenChatMessages } from './chat/open-messages'
import { FileCard, FileChip, INLINE_IMAGE_TYPES, INLINE_VIDEO_TYPES, OutputMedia } from './chat/FileChip'
import { filesOfTurns, helpersBack } from './chat/view'
import { helpersTurn, liveBlocks, liveKind, statusLine, statusWords } from './chat/status'
import { liveKey, liveKeyOf, useLiveSelect } from '../state/live-words'
import { NOTICE } from '../../shared/contract/chat-codes'
import { ChatList } from './chat/ChatList'
import { ThreadLoading } from './chat/ThreadLoading'
import { copyText } from './chat/copy'
import { pendingModelMarker, threadMarkers, type ThreadMarker as ThreadMarkerData } from './chat/markers'
import { DiagramsBeforeContext, diagramsBefore } from './chat/diagram-numbers'
import { fmtMarkerTime } from '@/lib/format'
import { display, nowOf } from '../state/display'
import { EarlierPages, JumpToLatest, LongText, NoteMarker, ThreadLog, ThreadMarker, ThreadRow, ThreadScroller, ThreadStub, ThreadViewport, UserTurn } from '../ui/agent/thread'
import { useRowWindow } from '../ui/agent/row-window'
import { holdView } from '../ui/agent/hold-view'
import { ViewChat, rowKeysIn } from '../ui/agent/view-memory'
import { DiagramScopeContext } from './chat/markdown/diagram-scope'

/** Shown on hover and focus, always on a phone or a touch screen. */
const REVEAL = 'opacity-0 transition-opacity duration-120 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100 pointer-coarse:opacity-100 data-[on=1]:opacity-100'

/** A phone menu's thumbs: a radio item that looks like the menu's other rows (MenuItem), its own check at the right. */
const RATE_ITEM = 'h-9.5 pl-2.5 text-base text-foreground [&>span:first-child]:hidden'

/** Thumbs up or down on an answer: a pressed toggle, filled while on. */
function Rate({ icon, label, on, onClick }: { icon: string; label: string; on: boolean; onClick: () => void }) {
  return (
    <IconButton icon={icon} label={label} tip={false} size={17} variant="action" box="icon-sm" filled={on} aria-pressed={on} onClick={onClick} className={cn(on && 'text-foreground hover:text-foreground')} />
  )
}

export function Chats() {
  const chatList = useUi(s => s.chatList)
  // The side panel shows only beside its own chat, on a desktop. It sits beside the page's column, in the slot the split keeps
  // for it (a portal keeps it in this tree), so the split runs the window's full height; the thread here narrows with it.
  const panel = useUi(shownPanel)
  const slot = useContext(PanelSlot)
  if (chatList) return <ChatList />
  return (
    <div className="flex min-h-0 flex-1">
      <Thread />
      {panel && slot && createPortal(<Suspense fallback={null}><SidePanel file={panel} /></Suspense>, slot)}
    </div>
  )
}

type UserMsg = Extract<ChatMessage, { role: 'user' }>
type AgentMsg = Extract<ChatMessage, { role: 'agent' }>
/** The thread as it shows: a question, a note, or an answer turn (every agent message in a row, in one card). */
type Block = { kind: 'user'; m: UserMsg; at: number } | { kind: 'event'; m: Extract<ChatMessage, { role: 'event' }>; at: number } | { kind: 'turn'; ms: AgentMsg[]; at: number }

function blocksOf(msgs: ChatMessage[]): Block[] {
  const out: Block[] = []
  msgs.forEach((m, at) => {
    const prev = out[out.length - 1]
    if (m.role === 'agent') { if (prev?.kind === 'turn') prev.ms.push(m); else out.push({ kind: 'turn', ms: [m], at }) }
    else if (m.role === 'user') out.push({ kind: 'user', m, at })
    else out.push({ kind: 'event', m, at })
  })
  return out
}

/** A message's first words, to tell its buttons apart from the next message's. */
const firstWords = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ')
  return t.length <= 40 ? t : t.slice(0, 40).replace(/\s+\S*$/, '') + '…'
}

/** A message typed while the answer streams: it waits above the composer. Send now stops the answer and sends it (H8).
 *  After Stop it waits paused: only Send now sends it (D). Edit waits while another message is being edited (F). While the chat waits for an answer it can only be removed. */
function QueuedChip({ q, editing, waiting, onEdit, onSendNow, onRemove }: { q: QueuedMsg; editing: boolean; waiting: boolean; onEdit: (q: QueuedMsg) => void; onSendNow: (q: QueuedMsg) => void; onRemove: (q: QueuedMsg) => void }) {
  const phone = useUi(s => s.phone)
  const words = firstWords(q.text)
  return (
    <div data-queued data-paused={q.paused || undefined} className="flex min-w-0 items-center gap-1.5 rounded-2xl border border-border bg-card py-1.5 pr-1.5 pl-3 text-sm shadow-float">
      <Icon name={q.paused ? 'pause' : 'schedule_send'} size={16} className="flex-none text-muted-foreground" />
      <span className="flex-none text-muted-foreground">{q.paused ? 'Paused' : 'Queued'}</span>
      <span className="ellipsis min-w-0 flex-1 text-foreground-2">{q.text}</span>
      <IconButton icon="edit" label={`Edit queued message: ${words}`} tip="Edit" size={17} box="icon-sm" disabled={editing || waiting} onClick={() => onEdit(q)} className={cn('flex-none', phone && TAP)} />
      {!waiting && <Button data-queued-send variant="soft" size="sm" aria-label={`Send now: ${words}`} onClick={() => onSendNow(q)} className={cn('flex-none', phone && TAP)}>Send now</Button>}
      <IconButton data-queued-remove icon="close" label={`Remove queued message: ${words}`} tip="Remove" size={17} box="icon-sm" onClick={() => onRemove(q)} className={cn('flex-none', phone && TAP)} />
    </div>
  )
}

const NO_QUEUE: QueuedMsg[] = []
/** A blank New Task's composer: the box that opens, held open (its first send turns it into the chat's box). */
const NEW_TASK_COMPOSER: ComposerFlex = { open: true }
/** An answer turn's card. Its hairline is clear, so its box matches every other card the thread draws. */
const CARD = 'box-border flex max-w-full min-w-0 flex-col gap-3.5 self-start rounded-3xl border border-transparent bg-card py-4'
/** A live turn's text part, the newest one or not (bubbles.ts `mayBeAnswer` picks which may be the answer): every one
 *  wears the answer card's look from its first word, so nothing changes colour while the turn runs or when it ends; at
 *  the turn's end the notes before the answer fold into the steps row (Wasim, 2026-12-14, as asked of the answer on 2026-12-11). */
const NOTE = CARD
const STEP_UP = 'transition-colors duration-200 ease-out motion-reduce:transition-none'
/** Parts with no box of their own (a table, a work row, an error, a stage line): between notes they keep the notes' inset,
 *  as they would inside the card. Cards (drafts, actions, a skill or routine) keep their full width. */
const BARE = new Set(['table', 'workRow', 'error', 'notInThisStage'])
/** A live block's part: its words are read from the live words (Parts.tsx `TextPart`), not from here. */
const LIVE_PART: MessagePart = { type: 'text', text: '' }

// The job row and card load with the first chat, outside Today's first load (scripts/check-bundle.mjs).
// A module Vite's preload-error handling left undefined never settles, so the fallback (nothing) stays until the reload.
const JobStatus = lazy(async () => {
  const m = await import('./chat/JobStatus')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.JobStatus }
})
// The side panel loads with the first file it shows (its page frame and sheet are the Library's, outside Today's first load).
const SidePanel = lazy(async () => {
  const m = await import('./chat/panel/SidePanel')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.SidePanel }
})
// The fold's hold loads with the first chat too (it renders from the thread's first paint, long before a turn ends).
const FoldHold = lazy(async () => {
  const m = await import('../ui/agent/fold-hold')
  return m === undefined ? new Promise<never>(() => {}) : { default: m.FoldHold }
})

function Thread() {
  useTraces()
  useChunk(stepLater)
  useCardFolds()
  useRecheckOpenCards()
  const ctx = useCtx()
  const fresh = useUi(s => s.fresh)
  const chatId = useUi(s => s.chatId)
  const phone = useUi(s => s.phone)
  const feedback = useUi(s => s.feedback)
  const run = useUi(openRun)
  // From the view, not the run's life: the run outlives its last turn, and Regenerate, Edit and the status line
  // are back to normal the moment the turn ends.
  const thinking = useUi(openAnswering)
  const view = useUi(s => { const k = openChatKey(s, agent.read()); return k !== null && Object.hasOwn(s.views, k) ? s.views[k] : undefined })
  const link = useSyncExternalStore(agent.onLink, agent.link)
  // Only the kind of the live words, not the words: each batch of them redraws the live notes (LiveSteps.tsx), not the thread.
  const liveOf = useLiveSelect(openChatKey({ fresh, chatId }, ctx.data), t => liveKind(view, t))
  // Which of the turn's blocks show live words (a block's start or end redraws the thread; its words, only its note).
  const liveShown = useLiveSelect(openChatKey({ fresh, chatId }, ctx.data), t => liveBlocks(view, t))
  const editingId = useUi(s => s.editMsg?.id)
  const { ask, patch, showToast, regenerate, rateAnswer, go, deleteMessages, startEdit, unqueue, sendQueuedNow, rowKeyOf, newChat, openSidePanel } = useUi.getState()
  // The file the side panel shows, so its card under the answer shows it open.
  const shownFileId = useUi(s => shownPanel(s)?.fileId ?? null)
  const [menuId, setMenuId] = useState<string | null>(null)
  // Edit of a queued message over a draft asks first.
  const [replacing, setReplacing] = useState<QueuedMsg | null>(null)
  // A New Task card dragged over the composer: the box lights up to take it.
  const [glow, setGlow] = useState(false)
  // Replace puts focus in the composer; closing the question must not take it back to the Edit button.
  const replaced = useRef(false)
  const viewport = useRef<HTMLDivElement>(null)

  // Null for a new chat, and when there are no chats at all (day one): the thread then starts empty.
  const openId = openChatKey({ fresh, chatId }, ctx.data)
  const localQueue = useUi(s => (openId === null ? NO_QUEUE : s.queued[openId] ?? NO_QUEUE))
  // What the agent holds waiting in the run, then what waits paused here (after a reload).
  const sentQueue = run?.sent
  const queue = useMemo(() => (sentQueue?.length ? [...sentQueue, ...localQueue] : localQueue), [sentQueue, localQueue])
  // After Send now or Remove, focus goes to the chip that takes that one's place (the same button), else to the field;
  // on a phone to Send instead (the field would pop the keyboard), or to "+" while Send is off or Stop holds its place
  // (a tap or Enter there would stop the answer just asked).
  const queueList = useRef<HTMLDivElement>(null)
  const focusAfter = useRef<{ at: number; button: 'send' | 'remove' } | null>(null)
  useLayoutEffect(() => {
    const f = focusAfter.current
    if (!f) return
    focusAfter.current = null
    const chips = queueList.current?.querySelectorAll<HTMLElement>('[data-queued]') ?? []
    const chip = chips.length ? chips[Math.min(f.at, chips.length - 1)] : undefined
    const send = document.querySelector<HTMLButtonElement>('[data-composer] [data-composer-send][aria-label="Send"]')
    const away = !window.matchMedia(PHONE_QUERY).matches ? document.querySelector<HTMLElement>('[data-composer] textarea')
      : send && !send.disabled ? send : document.querySelector<HTMLElement>('[data-composer] button[aria-label^="Attach"]')
    const target = chip?.querySelector<HTMLElement>(`[data-queued-${f.button}]`) ?? away
    target?.focus()
  }, [queue])
  const chipAction = (q: QueuedMsg, button: 'send' | 'remove') => {
    focusAfter.current = { at: queue.indexOf(q), button }
    if (button === 'send') sendQueuedNow(q.id); else unqueue(q.id)
    // Nothing changed (it had already gone): no focus move waits for a later change.
    if (openId === null || (useUi.getState().queued[openId] ?? NO_QUEUE) === localQueue && (openRun(useUi.getState())?.sent ?? NO_QUEUE) === (run?.sent ?? NO_QUEUE)) focusAfter.current = null
  }
  const queueStatus = queue.length === 0 ? '' : `${queue.length} ${queue.length === 1 ? 'message' : 'messages'} ${queue.every(q => q.paused) ? 'paused' : 'queued'}`
  const history = useUi(s => (openId === null ? undefined : s.history[openId]))
  const fromSlack = useFromSlack()
  const startedHere = useUi(s => openId !== null && s.started.some(c => c.id === openId))
  // Stored, or named by the address and not in the list: a stored chat until the server says otherwise (notes.ts).
  const source = chatSource(openId, { chats: ctx.data.chat.chats, status: demo ? null : ctx.data.resources.chat.status })
  const loadHistory = useUi(s => s.loadHistory)
  // Opening a chat reads its page in the open's own change (store.ts `openChat`); this reads one the app opened another
  // way (the newest chat, a list that came in), and again when it was read before a gap in the live updates (`stale`):
  // a turn may have come and gone unseen.
  const stale = history?.stale === true
  useEffect(() => { if (openId !== null && source !== 'fresh') loadHistory(openId) }, [openId, source, loadHistory, stale])
  const msgs = useOpenChatMessages()
  useCarryOn()
  // What the newest card says about the turn (status.ts `CardWait`): an action card the live turn ends on, a question the
  // composer asks, or an answer here the agent carries on from.
  const newest = thinking && view?.live ? msgs.findLast(m => m.role === 'agent' && m.trace === view.live) : undefined
  // Counted by the agent's messages: the person's own message the answer queues isn't what it resumes.
  const composerCard = openId === null ? null : composerWait(openId, msgs.reduce((n, m) => n + (m.role === 'agent' ? 1 : 0), 0), thinking)
  const cardWait = newest?.role === 'agent' ? cardWaitOf(newest.part) : composerCard
  const line = statusLine(thinking, view, liveOf, run !== undefined && run.runId !== null, cardWait)
  const thinkingText = statusWords(line)
  // The task's clock (task-clock.ts): from the person's message through every step and card until the chat stops working on
  // it; while a question waits on the person (not answering), only a clock already running carries on.
  const anchor = thinking || cardWait !== null ? taskAnchorOf(view, run?.asked ?? null) : null
  const clockStart = taskStart(openId ?? '', anchor !== null && !thinking ? { ...anchor, keep: true } : anchor)

  // The turns this view saw running, in this chat: only their text is revealed word by word (what's already there when a chat
  // opens, a reload or a reopened chat is not), and a reveal that began runs on after the run ends. A turn counts only when it
  // is first seen after the chat's history is in (or the chat was started here): on a reload the replayed run shows up while
  // the history is still loading, and that turn never counts (`skip`). Adjusted during render (React redraws at once), so a
  // turn is in before its first part draws.
  const historyIn = source === 'fresh' || startedHere || history?.state === 'ready'
  // Opening a stored chat: a quiet loading state until its history is in (from the first frame, before the read's own
  // state lands), and a plain line if nothing could be read. A chat that is gone keeps the loading state while the app
  // moves on from its link (chat-known.ts).
  const firstRead = source !== 'fresh' && msgs.length === 0
  const listed = ctx.data.chat.chats.some(c => c.id === openId && !ctx.agent.chatDeleted[c.id])
  const movingOn = waitsToMoveOn({ gone: history?.gone === true, listed, serverList: ctx.data.resources.chat.status })
  const historyFailed = firstRead && history?.state === 'error' && !movingOn
  // A task whose first turn is still to begin (a fix just started from Today) has nothing stored yet: its first message
  // comes with the run being followed, so it is still loading, not empty.
  const historyLoading = firstRead && !historyFailed && (history?.state !== 'ready' || (run !== undefined && !thinking))
  // The speed marks (lib/marks.ts): this chat's history is on screen, and the status line shows its state.
  const badgeShown = thinkingText !== ''
  useEffect(() => { if (openId !== null && historyIn) painted('chat-painted') }, [openId, historyIn])
  useEffect(() => { if (openId !== null && badgeShown) painted('badge-live', openId) }, [openId, badgeShown])
  const [seen, setSeen] = useState<{ key: string | null; ids: ReadonlySet<string>; skip: ReadonlySet<string> }>({ key: openId, ids: new Set(), skip: new Set() })
  let seenNow = seen.key === openId ? seen : { key: openId, ids: new Set<string>(), skip: new Set<string>() }
  // This tab's own run (a send from here) always counts; a turn only the stream reports (`view.live`, a replay) counts once
  // the history is in.
  for (const [t, counts] of [[run?.turnId, true], [view?.live, historyIn]] as const) {
    if (!t || seenNow.ids.has(t) || seenNow.skip.has(t)) continue
    seenNow = counts ? { ...seenNow, ids: new Set([...seenNow.ids, t]) } : { ...seenNow, skip: new Set([...seenNow.skip, t]) }
  }
  if (seenNow !== seen) setSeen(seenNow)
  // Answers with words still to come (revealed, or written live): the log is busy while there are any, so a screen reader
  // doesn't read half an answer.
  const [revealing, setRevealing] = useState<ReadonlySet<string>>(() => new Set())
  const onBusy = useCallback((id: string, busy: boolean) => setRevealing(cur => {
    if (cur.has(id) === busy) return cur
    const next = new Set(cur)
    if (busy) next.add(id); else next.delete(id)
    return next
  }), [])

  const threadKey = openId ?? 'new'
  // Show more or less, and opening an answer's steps or sources, keeps the reader where they are: it grows below, the view doesn't follow it down.
  const onToggleLong = () => holdView(viewport.current)
  // The live turn's helpers, for the status line (it names them while one works).
  const liveHelpers = view?.live != null ? { frames: view.helperFrames[view.live], turnId: view.live } : {}
  // Once they all reported back and the answer's words take the line's place, they fold into the steps row early: it's the
  // row the turn's end draws in the same place.
  /**
   * The live turn's steps row: once its helpers are back, or once it holds a note (`rowNotesOf`, a code mode call's), with
   * that note's steps under it. The element the row is when the turn ends.
   */
  const helpersFold = (keep: string, row: ReturnType<typeof rowNotesOf> | null = null) => {
    if (view?.live == null) return null
    const helpers = !helpersTurn(line) && helpersBack(liveHelpers.frames)
    if (!helpers && !row?.notes.length) return null
    return <StepsLine trace={null} traceId={view.live} live={row?.notes.length ? row.steps : view.turnSteps[view.live] ?? []} notes={row?.notes} frames={helpers ? liveHelpers.frames : undefined} workedMs={undefined} keep={keep} onToggle={onToggleLong} />
  }
  // The newest question: a new ask pins it near the top while its answer grows under it.
  const newestQuestion = msgs.findLast(m => m.role === 'user')?.id
  const markers = useMemo(() => threadMarkers(msgs, display()), [msgs])
  const marker = (k: ThreadMarkerData) => {
    if (k.kind === 'time') return <ThreadMarker key="time" kind="time">{fmtMarkerTime(k.at, nowOf(), display())}</ThreadMarker>
    // A model the Models list doesn't name (retired, or a raw id) gets no marker: a raw model id is never shown.
    const label = ctx.data.models.find(x => x.id === k.model)?.label
    return label ? <ThreadMarker key="model" kind="model">Switched to {label}</ThreadMarker> : null
  }
  const marks = (id: string) => markers.get(id)?.map(marker)
  // The turn waiting for its first part already says which model it runs on: the same marker its first part would bring.
  const pendingMark = pendingModelMarker(msgs, view?.live ? view.turns[view.live]?.model : undefined)
  // The live turn's blocks, each drawn as the note its stored part will be: keyed `liveKey`, which the part keeps
  // (`liveKeyOf`), so a block is one element from its first live word to its stored form, its reveal carrying on in place.
  const liveTurn = liveShown === null ? undefined : view?.live ?? undefined
  const liveKeys = useMemo(() => (liveShown === null || liveTurn === undefined ? [] : liveShown.split(',').map(b => ({ block: Number(b), key: liveKey(liveTurn, Number(b)) }))), [liveShown, liveTurn])
  const partKey = (id: string) => (openId === null ? undefined : liveKeyOf(openId, id)) ?? id
  const diagrams = useMemo(() => diagramsBefore(msgs, liveKeys.map(l => l.key)), [msgs, liveKeys])

  // The tools the agent can read now, as the composer lists them: built-in and connected by address, not paused, not
  // disconnected, none on day one.
  const tools = chatTools(ctx)
  const connected = tools.keys.map(k => toolDetail(ctx.data, k).name)
  const emptyTools = connected.length === 0 ? emptyToolsNote(ctx.data, tools.connected) : null
  const workIn = connected.length > 0 ? workInLine(connected) : null

  const copy = (text: string) => copyText(text)
  /** What follows a question up to the next one: its answer and a stopped note, hidden with it when it's asked again. */
  const answerOf = (at: number) => {
    const ids: string[] = []
    for (let j = at + 1; j < msgs.length && msgs[j].role !== 'user'; j++) ids.push(msgs[j].id)
    return ids
  }
  /** The question an answer or a stopped note belongs to, and what lies between. */
  const questionBefore = (at: number): { q: UserMsg; between: string[] } | null => {
    const between: string[] = []
    for (let j = at - 1; j >= 0; j--) {
      const m = msgs[j]
      if (m.role === 'user') return { q: m, between: between.reverse() }
      between.push(m.id)
    }
    return null
  }
  /** A queued message back in the composer, to change and send. */
  const putBack = (q: QueuedMsg) => {
    if (!unqueue(q.id)) return
    patch({ replyTo: q.quote ?? null, atts: q.atts ?? [] })
    useUi.getState().setComposerText(q.text, { focus: true })
  }
  // A draft, files or a quote in the composer would be lost: ask first.
  const editQueued = (q: QueuedMsg) => {
    const s = useUi.getState()
    replaced.current = false
    if (s.chatDraft.trim() || s.atts.length || s.replyTo) setReplacing(q); else putBack(q)
  }
  const bubbleMax = phone ? 'max-w-22/25' : 'max-w-18/25'
  const blocks = blocksOf(msgs)
  // Row keys (chat/row-keys.ts): a question keeps the key it was first shown under, past its `local-…` rename; an answer
  // turn is keyed by the question before it, so the turn being waited for has its row from Send and keeps it to the end;
  // and a turn keeps its key when an earlier page brings the parts and question above it. Kept per chat for this tab, with
  // the reader's place and open steps, which name rows by these keys (view-memory.ts).
  const keptKeys = openId === null ? new Map<string, string>() : rowKeysIn(openId)
  const rowKeys = threadRowKeys(blocks.map(b => (b.kind === 'user' ? { kind: 'user', key: rowKeyOf(b.m.id) } : b.kind === 'turn' ? { kind: 'turn', ids: b.ms.map(m => m.id) } : { kind: 'event', id: b.m.id })), thinking, keptKeys)
  const pendingKey = thinking && blocks.at(-1)?.kind !== 'turn' ? rowKeys[rowKeys.length - 1] : null
  // A long thread keeps the rows far from the view as stubs of their height (ui/agent/row-window.ts).
  const { far, heightOf, quiet } = useRowWindow(viewport, rowKeys.length, threadKey)
  // A question answered or an approval settled leaves the thread for its turn's steps row; a card not read yet waits.
  const folds: Folds = m => {
    const p = m.part
    // The demo's draft card: settled once approved (Today or here), told by the demo's own state.
    if (p.type === 'approval') return ctx.data.problems.some(x => x.id === p.problemId) && draftView(ctx, p.problemId).approvedAt !== null
    const f = cardFoldOf(p)
    return f === undefined ? undefined : f !== null
  }
  // The newest turn's answer card, held still when the turn ends: the element of its first part.
  const lastBlock = blocks.at(-1)
  const foldCard = lastBlock?.kind === 'turn' ? turnLayout(lastBlock.ms, folds).answer[0] : undefined
  const foldTarget: FoldTarget | null = foldCard ? { rowId: rowKeys[blocks.length - 1], cardId: foldCard.id, ended: !thinking || !!view?.starting } : null

  /**
   * The live turn's blocks with words, each a note as its stored part's (same element, same key, same list), after the
   * item `after` (its kind; undefined when it is the first). Inert while live: the words aren't checked yet.
   */
  const liveNotes = (after: 'note' | 'part' | 'answer' | undefined, px: string) => liveTurn === undefined ? [] : liveKeys.map(({ block, key }, j) => (
    <div key={key} data-note="" data-live-words="" aria-hidden="true" inert dir="auto" className={cn(j === liveKeys.length - 1 ? CARD : NOTE, STEP_UP, px, j > 0 || after === 'note' || after === 'answer' ? 'mt-1.5' : after === undefined ? '' : 'mt-2.5')}>
      {[<AgentPart key={key} id={key} chat={openId ?? undefined} part={LIVE_PART} trace={liveTurn} animate={seenNow.ids.has(liveTurn)} streaming live={{ turnId: liveTurn, block }} />]}
      {null}
    </div>
  ))

  /** Under an answer: the actions; on a phone Copy and "···". */
  const answerBar = (b: Extract<Block, { kind: 'turn' }>) => {
    const m = b.ms[b.ms.length - 1]
    const i = b.at + b.ms.length - 1
    const next = msgs[i + 1]
    const menuOpen = menuId === m.id
    // An error turn has no answer to act on (its steps line sits above its card).
    if (m.part.type === 'error') return null
    // The answer card's words: the notes folded above it are how the agent got there, not its answer.
    const txt = answerText(b.ms) || "Inhouse agent's answer"
    const ask0 = questionBefore(b.at)
    const question = ask0?.q
    // Thumbs belong to the turn, keyed by its first answer message: it doesn't change while the turn streams.
    const turnId = b.ms[0].id
    // A stopped turn's note goes with it when it is asked again.
    const tail = next?.role === 'event' ? [next.id] : []
    const turnIds = b.ms.map(x => x.id)
    const again = question && !fromSlack && (() => regenerate([question.id, ...(ask0?.between ?? []), ...turnIds, ...tail], { text: question.text, quote: question.quote, atts: question.atts }))
    const S = ctx.S
    // The send is a demo stub; the product has none.
    const sendChannel = showSendToChannel(demo !== null) ? ctx.data.tools.channels[0] : undefined
    const localControls = showLocalAnswerControls(demo !== null)
    const items: { icon: string; t: string; go: () => void; destructive?: boolean; sep?: boolean; locked?: boolean; disabled?: boolean }[] = [
      // A phone's row keeps Copy, the steps and "···": the rest of the row moves into the menu, the thumbs as a
      // radio pair after these.
      ...(phone ? [
        ...(fromSlack ? [] : [{ icon: 'reply', t: 'Reply', go: () => patch({ replyTo: txt.slice(0, 140) }) }]),
        ...(again ? [{ icon: 'refresh', t: 'Regenerate', go: again, disabled: thinking }] : []),
      ] : []),
      ...(sendChannel ? [{ icon: 'tag', t: `Send to ${sendChannel.name}`, sep: phone, go: () => { if (S >= sendChannel.need) showToast(`Send to ${sendChannel.name} isn't connected in this demo.`, { icon: 'info' }) }, locked: S < sendChannel.need }] : []),
      // Undo works from any chat: the store finds this chat wherever it is by then.
      ...(localControls ? [{ icon: 'delete', t: 'Delete', destructive: true, sep: true, go: () => { if (openId !== null) deleteMessages(openId, [...turnIds, ...tail]) } }] : []),
    ]
    // The product's desktop row may have nothing for the menu: then no "···" at all.
    const more = items.length === 0 ? null : (
      <DropdownMenu modal={false} open={menuOpen} onOpenChange={o => setMenuId(o ? m.id : null)}>
        <DropdownMenuTrigger asChild>
          <IconButton icon="more_horiz" label="More" tip={false} size={18} variant="action" box="icon-sm" className="flex-none" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" alignOffset={-4} collisionPadding={16} aria-label="Message actions" aria-labelledby={undefined} className="w-menu-message max-w-screen-gutter border-input">
          {items.map((it, j) => (
            <Fragment key={it.t}>
              {it.sep && j > 0 && <DropdownMenuSeparator className="mx-0 my-1" />}
              <MenuItem variant={it.destructive ? 'destructive' : 'default'} locked={it.locked} disabled={it.disabled} onSelect={it.go}>
                <Icon name={it.icon} size={18} />
                <span className="flex-1">{it.t}</span>
                {it.locked && <StageTag tag="Act" icon={false} />}
              </MenuItem>
              {/* A phone's thumbs: one pick or none, announced as checked. Picking the one that's on takes it back. */}
              {localControls && phone && j === (again ? 1 : 0) && (
                <DropdownMenuRadioGroup aria-label="Rate this answer" value={feedback[turnId] ?? ''}>
                  {([['up', 'thumb_up', 'Good answer'], ['down', 'thumb_down', 'Bad answer']] as const).map(([v, icon, t]) => (
                    <DropdownMenuRadioItem key={v} value={v} onSelect={() => rateAnswer(turnId, v)} className={RATE_ITEM}>
                      <Icon name={icon} size={18} fill={feedback[turnId] === v} />
                      <span className="flex-1">{t}</span>
                      {feedback[turnId] === v && <Icon name="check" size={18} />}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              )}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
    const copyBtn = <IconButton icon="content_copy" label="Copy message" tip="Copy" size={17} variant="action" box="icon-sm" className="flex-none" onClick={() => copy(txt)} />
    if (phone) {
      return (
        <div data-on="1" className="relative mt-1.5 flex max-w-full items-center gap-0.5 self-start rounded-md pl-1 text-sm text-foreground-3">
          {copyBtn}
          <span className="flex flex-none">{more}</span>
        </div>
      )
    }
    // The actions show on hover or focus, and stay while More is open so the menu's button never fades from under the pointer.
    const on = menuOpen ? '1' : undefined
    return (
      <div data-on={on} className="relative mt-1.5 flex flex-wrap items-center gap-0.5 self-start rounded-md pl-1 text-sm text-foreground-3">
        <span data-on={on} data-answer-actions className={cn('flex flex-wrap items-center gap-0.5', REVEAL)}>
          {!fromSlack && <IconButton icon="reply" label="Reply" size={17} variant="action" box="icon-sm" onClick={() => patch({ replyTo: txt.slice(0, 140) })} />}
          {copyBtn}
          {again && <IconButton icon="refresh" label="Regenerate" size={17} variant="action" box="icon-sm" disabled={thinking} onClick={again} />}
          {localControls && <Rate icon="thumb_up" label="Good answer" on={feedback[turnId] === 'up'} onClick={() => rateAnswer(turnId, 'up')} />}
          {localControls && <Rate icon="thumb_down" label="Bad answer" on={feedback[turnId] === 'down'} onClick={() => rateAnswer(turnId, 'down')} />}
          {more}
        </span>
      </div>
    )
  }

  // The new-task screen: a new chat, or a chat whose stored history came back empty. Never while a stored chat is read, nor
  // while a run of it is followed (its first message is on its way), nor for a task from Slack, which nothing here can ask.
  const isBlank = msgs.length === 0 && run === undefined && queue.length === 0 && (source === 'fresh' || history?.state === 'ready') && !fromSlack
  // On a computer New Task is the approved board's: the card fan under the composer. The phone keeps its stacked cards (decision 0031).
  const fan = isBlank && !phone
  const ideas = fan ? newTaskIdeas(ctx) : null
  // The fan's code isn't in Today's first load: its empty slots hold the room until it is in (the idle prefetch usually wins).
  const fanCode = useChunk(fanChunk, fan)
  const composerTools = ideas?.tools
  const newTaskComposer = useMemo<ComposerFlex | undefined>(() => (composerTools === undefined ? NEW_TASK_COMPOSER : { open: true, glow, ...(composerTools === 'all' ? {} : { tools: composerTools }) }), [composerTools, glow])
  const openTools = (c: PickCard) => { if (c.kind === 'fix' && c.tool !== null) go('app', { appKey: c.tool }); else go('apps') }
  // A notice that holds the turn back (the budget, a busy runner pool) is said in the status line, so the dock keeps its height.
  const notice = view?.notice && !view.damaged && view.notice.code !== NOTICE.paused && view.notice.code !== NOTICE.poolBusy && !view.budgetWait ? view.notice : null
  // Beside the fan, the board's notice: the quiet fill, 9px high padding and 13.5px words.
  const noteRow = cn('flex items-center gap-2 rounded-xl px-3 text-foreground-3', fan ? 'bg-fill py-2.25 text-notice' : 'bg-accent py-2 text-sm')
  const notices = (ctx.agent.paused !== null || notice || view?.damaged || link !== 'live') ? (
    <div data-chat-notice role="status" className="mb-2 flex flex-col gap-1.5">
      {link !== 'live' && (
        <div className={noteRow}>
          <Icon name={link === 'held' ? 'refresh' : 'info'} size={16} className="flex-none" />
          <span className="min-w-0 flex-1">{CONNECTION_TEXT[link]}</span>
          {link === 'reload' && <Button variant="soft" size="sm" onClick={() => location.reload()}>Reload</Button>}
        </div>
      )}
      {ctx.agent.paused !== null && (
        <div className={noteRow}>
          {/* Beside the fan, the board's own mark: two filled bars. */}
          {fan
            ? <Icon name="pause_bars" size={16} className="flex-none" />
            : <Icon name="pause" size={16} className="flex-none" />}
          <span className="min-w-0 flex-1">{NOTICE_TEXT.paused}</span>
        </div>
      )}
      {notice && (
        <div className={noteRow}><Icon name="info" size={16} className="flex-none" /><span className="min-w-0 flex-1">{notice.text}</span></div>
      )}
      {view?.damaged && openId !== null && (
        <div className={noteRow}>
          <Icon name="error" size={16} className="flex-none" />
          <span className="min-w-0 flex-1">{NOTICE_TEXT.session_damaged}</span>
          <Button variant="soft" size="sm" onClick={() => useUi.getState().resetSession(openId)}>Start fresh</Button>
        </div>
      )}
    </div>
  ) : null
  // What holds the ideas back, faded and out of reach: the notice over the composer says why.
  const held: FanHeld = ctx.agent.paused !== null ? 'paused' : link !== 'live' ? 'link' : notices !== null ? 'notice' : null

  return (
    <div className={threadColumn(isBlank, fan)}>
      {ideas ? (
        <NewTaskHead fan>
          {ideas.sub
            ? <p className="mt-3 text-md text-foreground-3">
                {ideas.sub.lead}
                {ideas.sub.link && <button type="button" onClick={() => go('apps')} className="font-medium text-foreground underline underline-offset-3">{ideas.sub.link}</button>}
                {ideas.sub.tail}
              </p>
            : <NoLineYet />}
        </NewTaskHead>
      ) : isBlank ? (
        <NewTaskHead>
          {workIn
            ? <p className="mt-2 text-md text-foreground-3">
                {workIn.lead}
                {workIn.more && <Button variant="link" className="h-auto p-0 text-md underline underline-offset-3" onClick={() => go('apps')}>{workIn.more}</Button>}
                {workIn.tail}
              </p>
            : emptyTools && <>
                <p className="mt-2 text-md text-foreground-3">{emptyTools.text}</p>
                <Button variant="outline" className="mt-3" onClick={() => go('apps')}>{emptyTools.kind === 'none' ? 'Connect tools' : 'Manage tools'}</Button>
              </>}
        </NewTaskHead>
      ) : (
        // Keyed by chat: each chat opens on its own (at its last question), and opening one doesn't read out its whole history.
        // Its diagrams draw in a frame of the chat's own (diagram-scope.ts). A chat the reader had scrolled away in comes back
        // where they left it, with what they had open (ViewChat, view-memory.ts).
        <DiagramScopeContext value={threadKey}>
        <ViewChat value={openId}>
        <ThreadScroller key={threadKey} hold={thinking || revealing.size > 0} viewport={viewport} className="min-h-0 flex-1">
          <ThreadViewport ref={viewport} className="px-(--app-pad-x)">
            <div className="mx-auto flex w-full max-w-chat-column flex-col pt-2">
              {/* Outside the log: earlier messages load above the first row, and the view keeps its place. */}
              {historyLoading && <ThreadLoading />}
              {historyFailed ? (
                <div className="mt-2 flex justify-center">
                  <Button variant="soft" size="sm" onClick={() => loadHistory(openId!)}>Couldn't load this task. Try again</Button>
                </div>
              ) : history && (history.next !== null || history.state === 'error') && (
                // A failed first read of a chat that already shows a live turn retries that read; otherwise the next page.
                <EarlierPages viewport={viewport} state={history.state} onMore={() => loadHistory(openId!, history.next !== null)} />
              )}
              {/* The conversation as a log, so screen readers hear each new answer once (not every thinking step). */}
              <DiagramsBeforeContext value={diagrams}>
              <ThreadLog aria-busy={revealing.size > 0 || line?.kind === 'words' || undefined} className="pb-14">
              {blocks.map((b, k) => {
                const mt = k === 0 ? 'mt-2' : b.kind === 'event' ? 'mt-3.5' : 'mt-5.5'
                if (far.has(rowKeys[k])) return <ThreadStub key={rowKeys[k]} id={rowKeys[k]} height={heightOf(rowKeys[k])} mt={mt} />
                if (b.kind === 'user') {
                  const m = b.m
                  return (
                    <ThreadRow key={rowKeys[k]} id={rowKeys[k]} aria-live={quiet(k)} anchor={m.id === newestQuestion} data-chat-msg className={`group/msg relative flex flex-col ${mt}`}>
                      {marks(m.id)}
                      {/* Desktop: the actions sit beside the bubble, out of the flow. Phone and touch: under it, always visible. */}
                      <UserTurn max={bubbleMax} selected={editingId === m.id} actions={
                        <div data-on={phone ? '1' : undefined} className={cn(phone ? 'mt-1' : 'absolute right-full bottom-0 mr-1.5 pointer-coarse:static pointer-coarse:mr-0 pointer-coarse:mt-1', 'flex items-center gap-0.5 rounded-md px-0.5 text-foreground-3', REVEAL)}>
                          <IconButton icon="content_copy" label="Copy message" tip="Copy" size={17} variant="action" box="icon-sm" onClick={() => copy(m.text)} />
                          {/* Editing sends the new question in place of this one and its answer, so not while one is being written. */}
                          {!fromSlack && <IconButton icon="edit" label="Edit message" tip="Edit" size={17} variant="action" box="icon-sm" disabled={thinking} onClick={() => startEdit(m, [m.id, ...answerOf(b.at)])} />}
                        </div>
                      }>
                        {m.quote && (
                          <div className="mb-2 flex gap-2 overflow-hidden rounded-lg bg-fill px-2.5 py-1.5 text-sm whitespace-nowrap text-foreground-3">
                            <Icon name="reply" size={15} />
                            <span className="overflow-hidden text-ellipsis">{m.quote}</span>
                          </div>
                        )}
                        <LongText text={m.text} keep={`long:${m.id}`} onToggle={onToggleLong} />
                      </UserTurn>
                      {m.atts && m.atts.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap justify-end gap-1.5 self-end">
                          {m.atts.map((f, j) => (
                            f.fileId !== undefined
                              ? <FileChip key={f.name + j} fileId={f.fileId} icon={f.icon} name={f.name} meta={f.meta} tap={phone} />
                              : <AttachmentChip key={f.name + j} icon={f.icon} name={f.name} meta={f.meta} />
                          ))}
                        </div>
                      )}
                    </ThreadRow>
                  )
                }
                if (b.kind === 'event') {
                  const m = b.m
                  // A stopped answer can be asked again (M11).
                  const stopped = !fromSlack && isStoppedNote(m) ? questionBefore(b.at) : null
                  return (
                    <ThreadRow key={rowKeys[k]} id={rowKeys[k]} aria-live={quiet(k)} data-chat-msg className={`group/msg relative flex flex-col ${mt}`}>
                      {marks(m.id)}
                      <NoteMarker>
                        <span>{m.text}</span>
                        {stopped && (
                          <Button variant="soft" size="sm" disabled={thinking} className={cn('-my-0.5', phone && TAP)}
                            onClick={() => regenerate(askedAgain(msgs.slice(msgs.indexOf(stopped.q), b.at + 1)), { text: stopped.q.text, quote: stopped.q.quote, atts: stopped.q.atts })}>
                            <Icon name="refresh" size={16} />Retry
                          </Button>
                        )}
                      </NoteMarker>
                    </ThreadRow>
                  )
                }
                const streaming = thinking && !view?.starting && b.at + b.ms.length === msgs.length // the turn before one still to start is over
                const endsTurn = !streaming
                const lastMsg = b.ms[b.ms.length - 1]
                const traceId = lastMsg.trace
                // A stored answer carries its turn's steps summary: its row is drawn from that, and the trace is read
                // only when the row opens. A turn without one (this view saw it end) reads its trace, as its words do.
                const summary = lastMsg.steps
                const tr = endsTurn ? traceOf(traceId, !summary) : null
                // Live, every part in its own place (text as a note); at the end the notes fold into the
                // steps row and the last text part is the answer card.
                const layout = endsTurn ? turnLayout(b.ms, folds) : null
                // Live, a note just before a code mode call is in the steps row from the start (bubbles.ts `rowNotesOf`).
                const row = streaming ? rowNotesOf(b.ms, view?.turnSteps[traceId] ?? [], traceId) : null
                const slots = turnSlots(b.ms, layout, folds, row?.notes)
                const workedMs = endsTurn ? workedMsOf(b.ms.map(m => m.trace), id => b.ms.find(m => m.trace === id)?.steps ?? traceOf(id)) : null
                // A turn this view saw running counts its steps as they came (no wait for the trace); one from history, its trace.
                const live = endsTurn && view !== undefined && Object.hasOwn(view.turns, traceId) ? view.turnSteps[traceId] ?? [] : undefined
                // And one it saw end `done` has its row from that moment, with or without steps it saw (StepsLine `ended`); so
                // does a plain answer it saw stopped, so its row never comes in a moment after Stop and pushes the page down.
                const endedAs = live !== undefined ? view?.turns[traceId]?.state : undefined
                const ended = endedAs === 'done' || ((endedAs === 'stopped' || endedAs === 'interrupted') && b.ms.some(m => m.role === 'agent' && m.part.type === 'text'))
                const px = phone ? 'px-4' : 'px-5'
                const space = (i: number) => {
                  if (i === 0) return ''
                  const [was, is] = [slots[i - 1].kind, slots[i].kind]
                  return was === 'answer' || (was === 'note' && is === 'note') ? 'mt-1.5' : 'mt-2.5'
                }
                return (
                  <ThreadRow key={rowKeys[k]} id={rowKeys[k]} aria-live={quiet(k)} data-chat-msg data-answer className={`group/msg relative flex flex-col ${mt}`}>
                    {marks(b.ms[0].id)}
                    {/* The finished steps, collapsed above the answer: from the moment the turn ends, its folded notes inside. */}
                    {!endsTurn ? helpersFold(`steps:${rowKeys[k]}`, row) : <StepsLine trace={tr} traceId={traceId} summary={summary} live={live} ended={ended} cut={endedAs === 'stopped' || endedAs === 'interrupted' || endedAs === 'failed'} fresh={live !== undefined && seenNow.ids.has(traceId)} notes={layout?.folded} cards={layout?.cards}
                      frames={live !== undefined ? view?.helperFrames[traceId] : undefined} workedMs={workedMs} model={ctx.data.models.find(x => x.id === lastMsg.model)?.label} keep={`steps:${rowKeys[k]}`} onToggle={onToggleLong} />}
                    {/* One list, keyed by part (turnSlots): a part keeps its element from its first live word to the end, a
                        card its state. The live blocks close the list, so the part that takes a block's place is its element. */}
                    {[...slots.map((x, i) => {
                      if (x.kind === 'answer') {
                        // One white card per answer: the last text part, stepped up from its note (a table just before
                        // it opens it), with what follows. Keyed by its first part, so it is the element that part had while live.
                        return (
                          <div key={partKey(x.key)} data-part-id={x.key} data-answer-card="" className={cn(CARD, STEP_UP, px, space(i))}>
                            {x.ms.map(y => <AgentPart key={partKey(y.id)} id={y.id} chat={openId ?? undefined} part={y.part} trace={y.trace} animate={seenNow.ids.has(y.trace)} streaming={false} onBusy={onBusy} />)}
                            {/* Every source the turn cites, a table above the card's included. A note and a part
                                slot have the same two children (their one-part list, then null here), so the part that
                                opens the card is the element it was. */}
                            <SourcesRow parts={b.ms.map(y => y.part)} trace={tr} traceId={traceId} keep={`sources:${x.key}`} onToggle={onToggleLong} />
                          </div>
                        )
                      }
                      const m = x.m
                      return x.kind === 'note'
                        ? (
                          <div key={partKey(x.key)} data-part-id={x.key} data-note="" dir="auto" className={cn(streaming && i === slots.length - 1 && mayBeAnswer(view, liveOf) ? CARD : NOTE, STEP_UP, px, space(i))}>
                            {/* A keyed list, then the card's sources slot, as in the card: the part keeps its
                                element and state (its reveal, its code's colours) when its note steps up. */}
                            {[<AgentPart key={partKey(m.id)} id={m.id} chat={openId ?? undefined} part={m.part} trace={m.trace} animate={seenNow.ids.has(m.trace)} streaming={streaming} onBusy={onBusy} />]}
                            {null}
                          </div>
                        )
                        : (
                          <div key={partKey(x.key)} data-part-id={x.key} className={cn('box-border flex max-w-full min-w-0 flex-col self-start', BARE.has(m.part.type) && px, space(i))}>
                            {[m.part.type === 'approval'
                              ? <ApprovalCard key={m.id} problemId={m.part.problemId} />
                              : <AgentPart key={m.id} id={m.id} chat={openId ?? undefined} part={m.part} trace={m.trace} animate={seenNow.ids.has(m.trace)} streaming={streaming} onBusy={onBusy} />]}
                            {/* The card's sources slot: a table that opens the card keeps its element. */}
                            {null}
                          </div>
                        )
                    }), ...(streaming ? liveNotes(slots.at(-1)?.kind, px) : [])]}
                    {/* The status line, under the turn's newest item, never inside a bubble (live words take its place). */}
                    {streaming && line !== null && line.kind !== 'words' && <StatusLine line={line} start={clockStart} steps={view?.liveSteps} {...liveHelpers} onToggle={onToggleLong} className={slots.length > 0 ? 'mt-3' : undefined} />}
                    {/* A question ended the turn: under it, the chat waits on the person's answer, then on the turn it resumes. */}
                    {!streaming && line !== null && line.kind !== 'words' && b.at + b.ms.length === msgs.length && <StatusLine line={line} start={clockStart} className="mt-3" />}
                    {/* The files this answer saved, each with Download. */}
                    {(() => {
                      const files = filesOfTurns(view, history?.files, new Set(b.ms.map(m => m.trace)))
                      return files.length > 0 && (
                        <>
                          {/* A picture or a video the agent saved shows under its answer, the column's width; its card keeps Download. */}
                          {files.some(f => INLINE_IMAGE_TYPES.has(f.contentType) || INLINE_VIDEO_TYPES.has(f.contentType)) && (
                            <div className="mt-1.5 flex w-full flex-col gap-3">
                              <OutputMedia files={files} />
                            </div>
                          )}
                          <div className="mt-1.5 flex w-full max-w-md flex-col gap-2 self-start">
                            {files.map(f => <FileCard key={f.fileId} fileId={f.fileId} name={f.name} contentType={f.contentType} bytes={f.bytes} tap={phone} open={f.fileId === shownFileId}
                              deck={{ ...(f.previewPages === undefined ? {} : { previewPages: f.previewPages }), live: streaming }}
                              onOpen={!phone && openId !== null && panelKindOf(f) !== null ? () => openSidePanel(openId, f) : undefined} />)}
                          </div>
                        </>
                      )
                    })()}
                    {/* The actions show once the turn is done, so the live log announces them once, not with every streamed part. */}
                    {endsTurn && answerBar(b)}
                  </ThreadRow>
                )
              }).concat(pendingKey === null ? [] : [
                // The turn the person waits for, a row of the log from Send: its parts fill this same row. Inside the
                // log's box, so it sits under the new question and not under Message Scroller's spacer.
                // Its children sit where an answer turn's row has them (marks, steps row, parts, status line), so the row
                // its first stored part makes keeps every element: the model marker, and a live note as its stored part.
                <ThreadRow key={pendingKey} id={pendingKey} data-pending-turn className={`group/msg relative flex flex-col ${blocks.length === 0 ? 'mt-2' : 'mt-5.5'}`}>
                  {pendingMark ? [marker(pendingMark)] : undefined}
                  {helpersFold(`steps:${pendingKey}`)}
                  {liveNotes(undefined, phone ? 'px-4' : 'px-5')}
                  {line !== null && line.kind !== 'words' && <StatusLine line={line} start={clockStart} steps={view?.liveSteps} {...liveHelpers} onToggle={onToggleLong} />}
                </ThreadRow>,
              ])}
              </ThreadLog>
              </DiagramsBeforeContext>
            </div>
          </ThreadViewport>
          <JumpToLatest focusAfter={() => document.querySelector<HTMLElement>('[data-composer] textarea')} />
          <Suspense fallback={null}><FoldHold target={foldTarget} viewport={viewport} /></Suspense>
        </ThreadScroller>
        </ViewChat>
        </DiagramScopeContext>
      )}
      {/* What the agent is doing, read out once per step (the visible line is in the card, hidden from the log). In one tree
          slot across blank and active states, so the first step of a first question is heard. */}
      <div role="status" className="sr-only">{spokenStatus(ctx.data, thinkingText, view?.liveSteps)}</div>

      {/* The bottom dock: toasts stack above it (data-bottom-dock). Kept in one tree slot across blank and active
          states so Composer never unmounts or drops focus on the first send. */}
      <div data-bottom-dock={!isBlank ? '' : undefined} className={dockBox(isBlank, fan)}>
        <div className={dockColumn()}>
          {queue.length > 0 && (
            <div ref={queueList} role="list" aria-label="Queued messages" className="mb-2 flex flex-col gap-1.5">
              {queue.map(q => (
                <div key={q.id} role="listitem" className="min-w-0">
                  <QueuedChip q={q} editing={editingId !== undefined} waiting={view?.waiting === true} onEdit={editQueued} onSendNow={x => chipAction(x, 'send')} onRemove={x => chipAction(x, 'remove')} />
                </div>
              ))}
            </div>
          )}
          {/* What holds the agent back, said where the person is about to type: a pause, a busy budget, a damaged session, a lost link. */}
          {/* The chat's long job, its progress and Cancel, then how it ended. */}
          <Suspense fallback={null}><JobStatus chatId={openId} view={view} /></Suspense>
          {notices}
          {/* Always there, so a screen reader hears each change to the queue. */}
          <div role="status" className="sr-only">{queueStatus}</div>
          <AskedHere chatId={openId} slack={history?.slack}><Composer variant="chat" showToolsLabel={isBlank && !phone} flex={isBlank ? newTaskComposer : undefined} /></AskedHere>
        </div>
      </div>

      {ideas ? (
        <NewTaskBelow fan>
          {fanCode ? <fanCode.PickFan ideas={ideas} held={held} onGlow={setGlow} onTools={openTools} /> : <FanSlots />}
        </NewTaskBelow>
      ) : isBlank && (
        <NewTaskBelow>
          <PromptBentoSlot {...todaySamples(ctx, nowOf(), display())} onAsk={q => { void ask(q) }} onRoutine={t => newChat(t)} />
        </NewTaskBelow>
      )}
      {replacing && (
        <Confirm label="Replace your draft?" title="Replace your draft?" action="Replace" onCancel={() => setReplacing(null)}
          closeFocus={() => (replaced.current ? document.querySelector<HTMLElement>('[data-composer] textarea') : null)}
          onConfirm={() => { replaced.current = true; putBack(replacing); setReplacing(null) }}>
          The queued message takes the place of what's in the box now.
        </Confirm>
      )}
    </div>
  )
}
