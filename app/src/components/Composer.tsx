// The ask box on Today and in Chats, built on InputGroup (the card, the field and its addons): attach (also by paste and drop), tools chip, model picker, dictate (use-dictation.ts and src/dictation/), send or stop.
// In a chat it also queues a message while the answer streams, shows "Editing" while a sent question is changed, and
// becomes the agent's waiting question (ComposerQuestion.tsx): its options above the field, the field its "Something else…".
// On a phone both boxes keep attach and send: the tools and the model move into "+", the logo stack and dictate leave (M27).
// On a computer, Today and a blank New Task use the box that opens (`flex`): a slim pill at rest that grows, in one
// bottom-anchored morph, into the full box with the tools stack on focus, words in the field or an attached card. It's
// the same elements restyled, so New Task's first send turns it into the chat's box without losing focus.
import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ChangeEvent, ClipboardEvent, DragEvent, MouseEvent, ReactElement } from 'react'
import { agent, demo } from '../agent'
import type { Attachment } from '../agent/types'
import { focusAtEnd, focusAttach } from '../lib/focus-field'
import { MAX_FILES, dropFile, keepFile } from '../state/pending-files'
import { activeMode, chatTools, emptyToolsNote, modelsReady, thinkingModes, toolDetail } from '../state/derive'
import { adminNames } from '../lib/admins'
import { openAnswering, openChatKey, toolsScope, useCtx, useUi } from '../state/store'
import { cn } from '@/lib/utils'
import { AttachmentChip, Button, Icon, IconButton, LogoCount, MenuContent, SwitchLook } from '../ui'
import { keepFocusIn } from '../ui/dialogs'
import { TAP } from '../ui/fields'
import { fileIcon, fileSize } from '@/lib/file-meta'
import { useDictation } from './use-dictation'
import { prepareChatAhead, prepareOnOpen } from '../state/prestart'
import { ATTACHMENT_NAME_TOO_LONG, NO_MODEL_YET, attachmentNameTooLong } from '../screens/chat/notes'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { ToolTile } from './ToolTile'
import { chunk } from '../lib/lazy-route'
import type { QuestionControl } from '../screens/chat/ComposerQuestion'
import { QUESTION_ANSWER_MAX_CHARS } from '../../shared/question-answers'
import { composerHeight, composerOpen, fieldContentHeight, FIELD_GROWTH_MAX, flexRoom, OPEN_FIELD_HEIGHT, OPEN_FOOT, usePressed } from './composer-open'
import { attentionLabel, toolsNeedingAttention } from './tools-attention'
import { ToolsAttention } from './ToolsAttention'

// A question waiting in the chat turns the composer into it (ComposerQuestion.tsx). It loads when a chat's composer
// first shows, outside Today's first load.
const questionChunk = chunk(() => import('../screens/chat/ComposerQuestion'))
const LazyQuestion = lazy(async () => {
  const m = await questionChunk.load()
  return m === undefined ? new Promise<never>(() => {}) : { default: m.ComposerQuestion }
})

// `null` for no tooltip: the control says it all (Send, Stop, the model's name), and a label would only cover the field.
function Tip({ label, sub, keys, children }: { label: string | null; sub?: string; keys?: string; children: ReactElement }) {
  if (label === null) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}{keys && <kbd className="ml-1.5 font-sans text-primary-foreground/70">{keys}</kbd>}{sub && <span className="block text-primary-foreground/70">{sub}</span>}</TooltipContent>
    </Tooltip>
  )
}

type Pop = null | 'attach' | 'tools' | 'model'
const PAGE_TITLES: Record<string, string> = { today: 'Today', chats: 'Tasks', approvals: 'Approvals', routines: 'Routines', activity: 'Activity', apps: 'Connectors', app: 'Connectors', skills: 'Skills', skill: 'Skills', memory: 'Memory', usage: 'Usage', settings: 'Settings' }
const MAX_LOGOS = 3
/** A chat with no tool switched off. */
const NONE_OFF: Readonly<Record<string, boolean>> = {}

const MENU = 'box-border max-w-screen-gutter border-input'
const ATTACH_ITEM = 'rounded-xl px-2'
const FILE_TYPES = 'PDF, spreadsheets, images, invoices'
// Radix draws its own check or dot at the left of checkbox and radio items; these rows show their own marker.
const OWN_MARK = 'pl-2.5 [&>span:first-child]:hidden'
const ROUND = 'flex size-8.5 flex-none items-center justify-center rounded-full'
// A disabled Send keeps its flat look, not Button's faded one; in the box that opens it takes no pointer unless it says why it waits.
const SEND = 'size-9 flex-none rounded-full disabled:bg-fill-strong disabled:text-muted-foreground disabled:opacity-100 disabled:pointer-events-auto'
// Stop while the agent works is red, so "this stops the agent" reads at a glance and never as Send. Same size and focus ring.
const STOP = 'bg-stop text-on-stop hover:bg-stop-hover'
// The bar over the field that says what Send will do (replying to an answer, editing a question). A `block-start` addon.
const NOTE_BAR = 'mb-2 -ml-1.5 w-auto cursor-default gap-2 rounded-lg bg-accent px-0 py-1.75 pr-2 pl-2.5 text-sm font-normal text-foreground-3'
// The box, the field's height and the bar under it: shared with ComposerFrame, so the frame's box is the composer's size.
const BOX = 'relative z-composer box-border h-auto w-full items-stretch rounded-2xl border-border bg-card pt-3 pb-2.5 pr-2.5 pl-4.5 text-left shadow-float'
const VARIANT_BOX = { today: 'max-w-composer', chat: 'mx-auto mb-safe-bottom max-w-composer' } as const
const FIELD = 'block min-h-8.5 flex-none py-(--app-composer-input-pad-y) text-md'
const BAR = 'relative mt-2.5 cursor-default gap-2 p-0 font-normal text-foreground'
// The addons carry the box's padding on the box itself (our card look), so they add none, and a click on them focuses nothing:
// InputGroupAddon's own click handler would focus the first <input> in the group, which here is the hidden file input.
const ADDON = { onClick: undefined } as const

// The box that opens (`flex`), from the approved board: a 56px pill at rest (+ 40px filled, the field on one line, the
// model, dictate and send on the right), open 110px (+ 34px outlined, the tools stack beside it, the field 44px tall
// 52px above the foot). Every part sits at its own place and moves there with the box (index.css `composer-morph`).
// The rows above the field (an attached card, files, a note) stay in the flow, stacked up from 96px above the foot.
const FLEX_BOX = 'relative z-composer box-border flex w-full flex-col items-stretch justify-end overflow-hidden border px-3.5 pt-0 text-left bg-card cursor-text composer-morph-box has-disabled:opacity-100'
// One composer width on every screen (--app-composer-width): a blank New Task and a chat's box stay 720px.
const FLEX_VARIANT_BOX = { today: 'max-w-composer', chat: 'mx-auto max-w-composer' } as const
const FLEX_FIELD_PLACE = 'absolute max-h-composer-input composer-morph'
const FLEX_FIELD = 'm-0 block min-h-0 w-auto resize-none rounded-none border-0 bg-transparent font-sans text-md leading-5.5 text-foreground shadow-none outline-0 field-sizing-fixed focus:shadow-none data-scrolled:mask-(--app-composer-fade)'
// Its right edge is set from the right group's width (`flexRoom`), so a longer model name never sits on the placeholder.
const FLEX_FIELD_AT = { open: 'bottom-13 left-3.5 h-11 overflow-y-auto whitespace-normal px-1 py-1', rest: 'bottom-4 left-14 h-5.5 overflow-hidden whitespace-nowrap px-1 py-0' } as const
// The button row: no box of its own, so each button is placed from the composer's foot and sides.
const FLEX_BAR = 'absolute inset-x-0 bottom-0 m-0 h-0 overflow-visible p-0'
const FLEX_PLUS = 'absolute flex items-center justify-center rounded-full border text-foreground-2 hover:bg-fill-hover composer-morph'
const FLEX_PLUS_AT = { open: 'bottom-2 left-3 size-8.5 border-border', rest: 'bottom-1.75 left-2 size-10 border-transparent' } as const
const FLEX_TOOLS = 'absolute bottom-2.75 left-13.5 h-8 gap-2.5 pr-2 pl-1.5 composer-morph'
/** The field's sides open: 14px, as the box's own padding. */
const FLEX_FIELD_OPEN_SIDE = 14
/** Where the tools stack starts, from the box's left. */
const FLEX_TOOLS_LEFT = 54
// The right group (model, dictate, send) on a 40px line 7px (rest) or 8px (open) up from the foot, 4px apart.
const FLEX_MODEL_AT = { open: 'right-22.5 bottom-2.75', rest: 'right-22 bottom-2.5' } as const
const FLEX_DICTATE_AT = { open: 'right-12.5 bottom-2.5', rest: 'right-12 bottom-2.25' } as const
// Send off is the board's quiet fill with faint ink.
const FLEX_SEND = 'absolute composer-morph disabled:text-faint'
const FLEX_SEND_AT = { open: 'right-2.5 bottom-2.5', rest: 'right-2 bottom-2.25' } as const

/** The box that opens, and what the page wants from it. Today and a blank New Task, on a computer only. */
export type ComposerFlex = {
  /** Kept open (a blank New Task): no pill, and focus leaving or Escape doesn't close it. */
  open?: boolean
  /** An attached card's title, as a chip over the field ("About: ..."). Attaching one opens the box and focuses the field. */
  about?: string | null
  /** What goes with the question as its quote while a card is attached (the card's own facts), so the field holds only the question. */
  quote?: string | null
  /** The chip's remove button was pressed (`false`), or the question was sent (`true`): the page drops the card. */
  onClearAbout?: (sent: boolean) => void
  /** The box opened or closed, so the page can make room. */
  onOpen?: (open: boolean) => void
  /** Which tools' logos show when open: the ones the agent reads (`all`, the default when it reads any), Shopify's only, or none. */
  tools?: 'all' | 'shopify' | 'none'
}

// Phase 1 limits on files a person adds. A file over them shows why and isn't added.
const MAX_MB = 50
/** The phone layout's breakpoint (App.tsx), read directly: the store's `phone` is set after the first render. */
export const PHONE_QUERY = '(max-width: 760px)'
/** A touch-only screen (no mouse, no hover): no Shift+Enter there, so Enter makes a new line and only Send sends.
 *  A narrow desktop window, or an iPad with a keyboard (it can hover), still sends on Enter. */
const TOUCH_QUERY = '(pointer: coarse) and (hover: none)'

/** Whether the device is touch-only, kept current when the query changes. */
function useTouchOnly() {
  const [touch, setTouch] = useState(() => window.matchMedia(TOUCH_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(TOUCH_QUERY)
    const on = () => setTouch(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return touch
}
/** Browsers without field-sizing get the field's height measured instead. */
const AUTO_SIZE = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')

/** `docked`: Today's composer at the foot of the page (cards above it), so its menus open upward as a chat's do. */
export function Composer({ variant, showToolsLabel, docked = false, flex }: { variant: 'today' | 'chat'; showToolsLabel: boolean; docked?: boolean; flex?: ComposerFlex }) {
  const ctx = useCtx()
  const { data } = ctx
  // The tools the agent can read now (built-in, then connected by address): the tools menu lists these, each with its
  // switch for this chat.
  const tools = chatTools(ctx)
  const TOOL_KEYS = tools.keys
  // Under them, the connected tools that can't be read now, each with why; an Admin (who may pause and connect) fixes one there.
  const attention = toolsNeedingAttention(ctx, agent.signsInBuiltIns())
  const me = useSyncExternalStore(agent.subscribe, agent.me)
  const draft = useUi(s => (variant === 'today' ? s.todayDraft : s.chatDraft))
  // The agent is answering in this chat: Send becomes Stop. Today always sends (it starts a chat of its own).
  // From the view (U-01): Stop and Enter-queues end with the turn, not with the run's release after it.
  const running = useUi(s => variant === 'chat' && openAnswering(s))
  const chatKey = useUi(s => (s.fresh ? '' : s.chatId ?? ''))
  // A sent question being edited in this chat: Send puts it in place of the old one and its answer.
  const editing = useUi(s => variant === 'chat' && s.editMsg !== null && s.editMsg.chatId === openChatKey(s, ctx.data))
  const composerFocus = useUi(s => s.composerFocus)
  const modelMenuAsk = useUi(s => s.modelMenuAsk)
  const atts = useUi(s => s.atts)
  const replyTo = useUi(s => s.replyTo)
  const modelSel = useUi(s => s.modelSel)
  // This chat's switches (the next chat's on Today and in a new chat): each chat keeps its own.
  const toolsKey = useUi(s => toolsScope(s, data, variant))
  const toolOff = useUi(s => s.toolOff[toolsKey]) ?? NONE_OFF
  const phone = useUi(s => s.phone)
  const touch = useTouchOnly()
  const page = useUi(s => s.page)
  const { patch, ask, go, stopRun, queueMessage, cancelEdit, sendEdit, switchTool } = useUi.getState()
  // A phone's box, Today's and a chat's: the tools and the model sit in "+", no logo stack or dictate (M27).
  const slim = phone
  const demoStubs = demo !== null // Google Drive and the page screenshot aren't wired: the demo alone shows them.
  const attachExample = data.tools.attachExamples?.[0]
  // With files the only thing to add, "+" opens the picker itself: a menu of one item is a wasted press.
  const picksFiles = !slim && !demoStubs && !attachExample
  // The box that opens, on a computer only (the phone keeps its box, decision 0031).
  const fx = slim ? undefined : flex
  const flexOn = fx !== undefined
  const about = fx?.about ?? null
  const editNote = useId()
  const toolsHead = useId()
  // The field's top edge fades once it scrolls (over 8 lines), so a cut line reads as more above (M12).
  const [scrolled, setScrolled] = useState(false)
  const [pop, setPop] = useState<Pop>(null)
  // A window widened with the phone's "+" menu open drops that menu without closing it: it's closed here.
  if (picksFiles && pop === 'attach') setPop(null)
  // Radix focuses a menu's trigger after it unmounts: keep an empty open box busy until focus lands.
  const [closingPop, setClosingPop] = useState(false)
  useEffect(() => { if (closingPop) { const id = window.setTimeout(() => setClosingPop(false), 0); return () => window.clearTimeout(id) } }, [closingPop])
  // A failed answer asked for the model menu (on a phone it lives in "+"). Only the chat's composer answers.
  const seenAsk = useRef(modelMenuAsk)
  useEffect(() => {
    if (modelMenuAsk === seenAsk.current) return
    seenAsk.current = modelMenuAsk
    if (variant !== 'today') setPop(slim ? 'attach' : 'model')
  }, [modelMenuAsk, slim, variant])
  // Limit notes belong to the chat they were shown in.
  const [rejectedIn, setRejectedIn] = useState<{ key: string; list: { name: string; reason: string }[] }>({ key: chatKey, list: [] })
  const rejected = rejectedIn.key === chatKey ? rejectedIn.list : []
  const setRejected = (list: { name: string; reason: string }[]) => setRejectedIn({ key: chatKey, list })
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const endDrag = () => { dragDepth.current = 0; setDragging(false) }
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const below = variant === 'today' && !docked
  // The chat's waiting question, while the composer asks it: its keys and Send go to the question (not while editing).
  const openKey = useUi(s => (variant === 'chat' ? openChatKey(s, ctx.data) : null))
  const question = useRef<QuestionControl | null>(null)
  // What a screen reader hears of the question while it's asked (ComposerQuestion's `onAsking`), null while it isn't.
  const [asking, setAsking] = useState<string | null>(null)
  const answering = asking !== null && !editing
  const toField = useCallback((typed?: string) => {
    if (typed !== undefined) patch({ chatDraft: useUi.getState().chatDraft + typed })
    if (inputRef.current) focusAtEnd(inputRef.current)
  }, [patch])

  // A chat's session starts ahead (state/prestart.ts): said when a chat's page opens (Today's once it holds words) and on
  // the first key typed. A new chat's waits only 60 s, so typing there keeps asking; a started chat's waits 15 minutes.
  const startsChat = variant === 'today' || chatKey === '', says = variant === 'chat' || draft !== ''
  useEffect(() => (says ? prepareOnOpen(() => useUi.getState().modelSel, startsChat ? null : chatKey) : undefined), [says, startsChat, chatKey])
  const setDraft = (v: string) => {
    if (v !== '' && (startsChat || draft === '')) prepareChatAhead(startsChat ? null : chatKey, modelSel)
    patch(variant === 'today' ? { todayDraft: v } : { chatDraft: v })
  }
  // While the models are read there is nothing to say: Send waits, and no "No model yet" bar flashes. A failed read says so.
  const { loading: modelsLoading, noModel } = modelsReady(data, ctx.agent.settings), whyNoModel = noModel && NO_MODEL_YET[noModel]
  // The box that opens: focus anywhere in it (its menus too, which React reaches through their portals), and the rows over
  // the field, measured whenever one comes, goes or changes, so the box grows by exactly their height.
  const groupRef = useRef<HTMLDivElement>(null)
  const dictation = useDictation({
    flex: () => flexOn, open: () => wasOpen.current, box: () => groupRef.current, field: () => inputRef.current,
    value: () => (variant === 'today' ? useUi.getState().todayDraft : useUi.getState().chatDraft), set: setDraft,
    scope: () => (variant === 'today' ? 'today' : openChatKey(useUi.getState(), ctx.data)),
    names: () => new Set([...data.people.members.map(m => m.name), ...TOOL_KEYS.map(k => toolDetail(data, k).name)].flatMap(name => name.toLowerCase().split(/\s+/))),
  })
  const { ui: Dictation, control, view: said } = dictation
  // From the press to the text landing: the field is read-only, and Send is off.
  const dictating = said.phase !== 'idle', recording = said.phase === 'recording'
  const [focused, setFocused] = useState(false)
  const [fieldFocused, setFieldFocused] = useState(false)
  const [above, setAbove] = useState(0)
  const [extra, setExtra] = useState(0) // the open field's growth past 44px, capped at the chat field's 8 lines
  const [modelWidth, setModelWidth] = useState(0)
  const everyMode = thinkingModes(data, ctx.agent.settings)
  const modes = everyMode.filter(m => m.on)
  // A model the person picked that an Admin has since switched off stays in the list, greyed, until they pick another.
  const offPick = everyMode.find(m => !m.on && m.id === modelSel)
  const listed = offPick ? [offPick, ...modes] : modes
  const sel = activeMode(data, ctx.agent.settings, modelSel)?.id ?? ''
  const modelLabel = modes.find(m => m.id === sel)?.label ?? ''
  const wasOpen = useRef(false), pressed = usePressed(flexOn)
  const open = fx !== undefined && composerOpen({ held: fx.open === true || said.held || said.row !== null, fieldFocused, draft, about: !!about, dragging, wasOpen: wasOpen.current, focused, busy: pressed || pop !== null || closingPop || dictating })
  useLayoutEffect(() => { wasOpen.current = open }, [open])
  // Measured again when the model button comes in (once the models are read) and when its label changes width.
  useLayoutEffect(() => {
    const box = groupRef.current
    if (!flexOn || !box) return
    const measure = () => {
      let h = 0
      for (const row of box.querySelectorAll<HTMLElement>(':scope > [data-align="block-start"]')) {
        const cs = getComputedStyle(row)
        h += row.offsetHeight + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom)
      }
      setAbove(h)
      setModelWidth(box.querySelector<HTMLElement>('[data-composer-model]')?.offsetWidth ?? 0)
    }
    measure()
    // A narrower window can wrap a row of files onto a second line: measured again as the box's width changes.
    const watch = new ResizeObserver(measure)
    watch.observe(box)
    return () => watch.disconnect()
  }, [flexOn, open, about, atts, rejectedIn, said.row, noModel, modelLabel, modes.length])
  const toldOpen = useRef(false)
  const onOpenChange = fx?.onOpen
  useLayoutEffect(() => { // the page's lift starts with the box's morph, same frame
    if (open === toldOpen.current) return
    toldOpen.current = open
    onOpenChange?.(open)
  }, [open, onOpenChange])
  // A card attached while this composer is mounted: the caret goes after the question the page put in the field.
  // A card already attached at mount (one that came back with the visit, '' until its words load) doesn't take focus.
  const seenAbout = useRef(about)
  useEffect(() => {
    if (about === seenAbout.current) return
    const back = seenAbout.current === ''; seenAbout.current = about
    if (!about || back || !inputRef.current) return
    focusAtEnd(inputRef.current)
  }, [about])
  /** A button that goes as it's pressed (a file's remove, Dismiss) hands focus on: open, to the field; at rest, Attach. */
  const keepFocus = () => flexOn && (open ? inputRef.current?.focus() : focusAttach(groupRef.current))
  /** A click on the box's own ground (not a button or the field) puts the caret in the field, as the field's padding would. */
  const focusFromBox = (e: MouseEvent<HTMLDivElement>) => {
    const t = e.target as Element
    // Clicks in a menu reach here through its portal; they aren't on the box.
    if (!e.currentTarget.contains(t) || t.closest('button, a, input, textarea')) return
    inputRef.current?.focus()
  }
  /** A press on the box's own ground (a gap, a line, a chip's words) keeps focus where it is: the browser would blur the
   *  field first, the box would start to close, and the click's refocus would open it again, a visible flicker. The
   *  disabled Send lets a press through (Chromium blurs the field on a press on it), except while it says "No model yet",
   *  whose tooltip needs the pointer; so does a row's button over the field (Safari won't focus it, and the blur would
   *  close an empty box and take the row away before its click). */
  const holdFocus = (e: MouseEvent<HTMLDivElement>) => {
    const t = e.target as Element
    if (!e.currentTarget.contains(t) || (t.closest('button:enabled, a[href], input, textarea') && !t.closest('[data-align="block-start"] button'))) return
    e.preventDefault()
  }
  const addAtts = (list: Attachment[]) => { patch({ atts: [...useUi.getState().atts, ...list] }); setPop(null) }
  const removeAllFiles = () => { for (const a of atts) if (a.pending !== undefined) dropFile(a.pending); patch({ atts: [] }); setRejected([]) }
  /** Files from the picker, a paste or a drop: the ones within the limits are added, the rest say why. */
  const takeFiles = (files: File[]) => {
    if (!files.length) return
    const have = useUi.getState().atts.length
    const ok: Attachment[] = []
    const bad: { name: string; reason: string }[] = []
    for (const file of files) {
      if (file.size > MAX_MB * 1e6) bad.push({ name: file.name, reason: `Over the ${MAX_MB} MB limit (20 MB for text files)` })
      else if (attachmentNameTooLong(file.name)) bad.push({ name: file.name, reason: ATTACHMENT_NAME_TOO_LONG })
      else if (have + ok.length >= MAX_FILES) bad.push({ name: file.name, reason: `Only ${MAX_FILES} files per message` })
      // The real client keeps the file until the send, which uploads it; the demo's chip is only its name and size.
      else ok.push({ name: file.name, meta: fileSize(file.size), icon: fileIcon(file.name), ...(agent.uploadsFiles() ? { pending: keepFile(file) } : {}) })
    }
    if (ok.length) addAtts(ok)
    setRejected(bad)
  }
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (!files.length) return
    // A copied file can carry its name as text too; only that text would land in the field.
    e.preventDefault()
    takeFiles(files)
  }

  // A chat that opens takes focus, on desktop only: on a phone it would pop the keyboard on every navigation.
  useEffect(() => {
    if (variant === 'chat' && useUi.getState().attachFirst) { patch({ attachFirst: false }); focusAttach(groupRef.current) }
    else if (variant === 'chat' && inputRef.current && !window.matchMedia(PHONE_QUERY).matches) focusAtEnd(inputRef.current, { preventScroll: true })
  }, [variant, chatKey, patch])

  // setComposerText({ focus: true }): focus the field with the caret after the text. Only a request made while this
  // composer is mounted counts: a count left from another page doesn't replay on mount (a store reset to 0 isn't one).
  const seenFocus = useRef(composerFocus)
  useEffect(() => {
    if (composerFocus === seenFocus.current) return
    seenFocus.current = composerFocus
    if (composerFocus && inputRef.current) focusAtEnd(inputRef.current)
  }, [composerFocus])

  // A chat's field grows with its text (field-sizing, or measured where missing) to its CSS max-height (8 lines). The box
  // that opens fixes its field's height for the morph, so measure it the same way while open and grow field, rows and box by the extra, capped at 8 lines.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    // While dictation's layer draws the words, their height comes from there.
    if (said.layered) { if (flexOn && open && said.inkHeight > 0) setExtra(Math.min(Math.max(said.inkHeight + 8 - OPEN_FIELD_HEIGHT, 0), FIELD_GROWTH_MAX)); return }
    if (!flexOn) { setExtra(0); if (AUTO_SIZE) return }
    else if (!open) { setExtra(0); el.style.height = ''; return }
    const measure = () => {
      if (flexOn) setExtra(Math.min(Math.max(fieldContentHeight(el, OPEN_FIELD_HEIGHT, (groupRef.current?.clientWidth ?? 0) - 2 * FLEX_FIELD_OPEN_SIDE) - OPEN_FIELD_HEIGHT, 0), FIELD_GROWTH_MAX))
      else el.style.height = `${fieldContentHeight(el)}px`
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [draft, flexOn, open, said.layered, said.inkHeight])

  // A drag that ends anywhere (dropped elsewhere, Escape, the window losing focus) clears the drop state. (App keeps
  // a file dropped outside the composer from opening in the browser.)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') endDrag() }
    window.addEventListener('drop', endDrag)
    window.addEventListener('dragend', endDrag)
    window.addEventListener('blur', endDrag)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('drop', endDrag)
      window.removeEventListener('dragend', endDrag)
      window.removeEventListener('blur', endDrag)
      window.removeEventListener('keydown', key)
    }
  }, [])

  // Stubs say what they are (M36).
  const notConnected = (what: string) => useUi.getState().showToast(`${what} isn't connected in this demo.`, { icon: 'info' })
  const canSend = !!draft.trim() && !noModel && !modelsLoading && about !== ''
  const send = () => {
    if (!canSend || dictating) return
    control?.movedOn()
    // Words typed under a waiting question are the person's own answer to it.
    if (answering && question.current) { question.current.send(draft); return }
    setRejected([])
    // Editing goes first: it replaces the old question (and stops an answer to it). Over a running answer a message
    // waits above the box for its turn.
    if (editing) sendEdit()
    else if (running) queueMessage()
    else {
      void ask(draft, { fromComposer: true, quote: (about && fx?.quote) || undefined })
      if (fx === undefined) return
      fx.onClearAbout?.(true)
      // Sent: the box closes, unless the page keeps it open (New Task, whose box becomes the chat's).
      if (fx.open !== true) { inputRef.current?.blur(); setFocused(false) }
    }
  }

  // What the agent can read now (not paused, not disconnected, none on day one), less what's switched off for this chat.
  // The count agrees with Tools and the tool pages (M17).
  const onTools = TOOL_KEYS.filter(k => !toolOff[k])
  // The box that opens shows the stack only open, and only for the tools the page names (none when nothing is read).
  const flexTools = fx?.tools ?? (TOOL_KEYS.length === 0 ? 'none' : 'all')
  const shownTools = flexTools === 'shopify' ? onTools.filter(k => k === 'shopify') : onTools
  const toolsHidden = flexOn && (!open || flexTools === 'none')
  const logosOn = shownTools.slice(0, MAX_LOGOS)
  const moreCount = shownTools.length - logosOn.length
  // Tools switched off for this chat and tools the agent can't read (paused, disconnected) are different things: the
  // label says one or the other, never a count that mixes them.
  // Where an order, product or customer can come from: the tools that hold them and that the agent can read now.
  const holders = TOOL_KEYS.filter(k => attachExample?.sources.includes(k)).map(k => toolDetail(data, k).name)
  const orderSources = holders.length < 2 ? `From ${holders[0] ?? 'your connected tools'}` : `From ${holders.slice(0, -1).join(', ')} or ${holders[holders.length - 1]}`
  const offHere = TOOL_KEYS.length - onTools.length
  const emptyTools = TOOL_KEYS.length === 0 ? emptyToolsNote(data, tools.connected) : null
  const claimNone = emptyTools?.kind === 'none'
  const toolsLabel = tools.connected === 0 ? (claimNone ? 'No tools connected yet' : '')
    : attention.length > 0 ? attentionLabel(attention.length)
    : offHere > 0 ? `${onTools.length} of ${TOOL_KEYS.length} tools on in this task`
      : tools.reading < tools.connected ? `${tools.reading} of ${tools.connected} tools connected` : `${tools.reading} tools connected`
  // The logos and their +N already say how many tools are read, so the plain "6 tools connected" isn't shown; the label
  // shows only when it says what the logos can't: none connected, some needing attention, some turned off in this chat,
  // or some not read yet. The button's name always carries it.
  const toolsNote = claimNone || attention.length > 0 || offHere > 0 || (tools.connected > 0 && tools.reading < tools.connected)
  const toolsName = `${logosOn.length ? `${logosOn.map(k => toolDetail(data, k).name).join(', ')}${moreCount > 0 ? ` +${moreCount} ` : ', '}` : ''}${toolsLabel}`

  // The tools switches for this chat and Manage tools: the tools menu, or "+" on a phone.
  const toolItems = (
    <>
      <DropdownMenuLabel id={toolsHead} className={cn('text-sm font-normal', slim ? 'px-2.5 pt-2 pb-1 text-muted-foreground' : 'pt-2 pb-1.5')}>Tools read in this task</DropdownMenuLabel>
      {/* The list scrolls under the fixed label and Manage tools, so every switch stays in reach however many tools. */}
      <DropdownMenuGroup aria-labelledby={toolsHead} data-tools-scroll className="max-h-list-cap min-h-0 overflow-y-auto overscroll-contain">
      {emptyTools && (
        <DropdownMenuLabel className="pt-0 pb-2 text-sm font-normal text-muted-foreground">{emptyTools.text}</DropdownMenuLabel>
      )}
      {TOOL_KEYS.map(k => {
        const on = !toolOff[k]
        return (
          <DropdownMenuCheckboxItem key={k} checked={on} className={OWN_MARK}
            onSelect={e => e.preventDefault()} onCheckedChange={() => switchTool(toolsKey, k, !on)}>
            <ToolTile k={k} detail={toolDetail(data, k)} />
            <span className="flex-1 text-base">{toolDetail(data, k).name}</span>
            <SwitchLook on={on} small />
          </DropdownMenuCheckboxItem>
        )
      })}
      </DropdownMenuGroup>
      <ToolsAttention rows={attention} admin={me?.can.editTechnical === true} detail={k => toolDetail(data, k)} admins={adminNames(data.people.members)} />
      <DropdownMenuSeparator className="mx-1.5 my-1" />
      <DropdownMenuItem className="px-2.5 py-2 text-sm font-strong" onSelect={() => go('apps')}>Manage tools →</DropdownMenuItem>
    </>
  )

  const side = below ? 'bottom' : 'top'
  const menuProps = { side, sideOffset: 8, collisionPadding: 16, onCloseAutoFocus: keepFocusIn(inputRef) } as const
  const onOpen = (name: Exclude<Pop, null>) => (shown: boolean) => { if (!shown && pop === name) setClosingPop(true); setPop(shown ? name : p => (p === name ? null : p)) }
  // The box that opens: each part's place at rest or open, and its height with the rows over the field and the field's extra.
  const at = open ? 'open' : 'rest'
  const boxHeight = composerHeight(open, above, extra)
  const flexStyle = flexOn ? { height: boxHeight, paddingBottom: open ? OPEN_FOOT + extra : undefined } : undefined
  const room = flexRoom(modelWidth)
  const fieldRight = open ? FLEX_FIELD_OPEN_SIDE : room.fieldRest
  const fieldStyle = flexOn ? { right: fieldRight, ...(open ? { height: OPEN_FIELD_HEIGHT + extra } : null) } : said.inkHeight > 0 ? { height: said.inkHeight + 2 * 6 } : undefined
  const toolsMax = `calc(100% - ${FLEX_TOOLS_LEFT + room.toolsEnd}px)`
  const toolsStyle = flexOn ? { maxWidth: toolsMax } : undefined
  // At rest, files take the field's slot as one compact note (and dictation's own line does, src/dictation/ui.tsx); the full rows over the field show only open.
  const rowsShown = !flexOn || open
  const restNote = flexOn && !open && !dictating && said.slot === null && (atts.length > 0 || rejected.length > 0)
  const restLabel = rejected.length > 0 ? (rejected.length === 1 ? rejected[0]!.name : `${rejected.length} files`) : (atts.length === 1 ? atts[0]!.name : `${atts.length} files`)
  const restRemoveLabel = rejected.length > 0 ? (rejected.length === 1 ? `Dismiss ${rejected[0]!.name}` : 'Dismiss rejected files') : (atts.length === 1 ? `Remove ${atts[0]!.name}` : 'Remove all files')

  const plus = (
    <InputGroupButton variant={null} size="icon-sm" data-composer-attach aria-label={recording ? 'Cancel dictation' : slim ? 'Attach, tools and model' : picksFiles ? 'Upload files' : 'Attach'} {...(recording ? { 'aria-haspopup': undefined, 'aria-expanded': undefined } : null)}
      // As a menu's button does, a press leaves focus where it is: an open empty box would close behind the picker.
      {...(picksFiles ? { onMouseDown: (e: MouseEvent) => e.preventDefault(), onClick: () => { if (recording) control?.cancel(); else fileRef.current?.click() } } : null)}
      className={flexOn
        ? cn(FLEX_PLUS, FLEX_PLUS_AT[at], pop === 'attach' ? 'bg-fill-hover' : open ? 'bg-transparent' : 'bg-fill')
        : cn(ROUND, 'text-foreground-2', pop === 'attach' ? 'bg-fill-hover' : 'bg-secondary hover:bg-fill-hover')}>
      {flexOn ? <Icon name="composer_plus" size={20} weight={400} /> : <Icon name="add" size={20} />}
    </InputGroupButton>
  )

  return (
    <InputGroup ref={groupRef} data-composer data-composer-flex={flexOn ? at : undefined} data-dragging={dragging || undefined} style={flexStyle}
      data-dictation={dictating ? said.phase : undefined} data-dictation-slot={said.slot?.kind} data-dictation-foot={said.foot !== null || undefined} data-dictation-setup={said.row?.kind === 'setup' || undefined} data-layered={said.layered || undefined}
      className={flexOn
        // Open, the rows over the field stack up from 96px above the foot; the pill has none (its padding would hold it taller).
        ? cn(FLEX_BOX, FLEX_VARIANT_BOX[variant], open ? 'rounded-composer-open pb-24' : 'rounded-composer-pill pb-0',
          focused ? 'border-border-strong' : 'border-input', open ? 'shadow-float' : 'shadow-card',
          'has-[[data-slot=input-group-control]:focus]:border-border-strong has-[[data-slot=input-group-control]:focus]:shadow-float',
          dragging && 'border-dashed border-border-strong has-[[data-slot=input-group-control]:focus]:border-border-strong')
        : cn(BOX, VARIANT_BOX[variant], 'justify-end', 'has-disabled:opacity-100 has-[[data-slot=input-group-control]:focus]:border-ring/45 has-[[data-slot=input-group-control]:focus]:shadow-composer-focus',
          // Focus is on Finish while they dictate, but the words go here.
          dictating && 'border-ring/45 shadow-composer-focus',
          dragging && 'border-dashed border-border-strong has-[[data-slot=input-group-control]:focus]:border-border-strong')}
      onMouseDown={flexOn ? holdFocus : undefined}
      onClick={flexOn ? focusFromBox : undefined}
      // Tracked in every box, so it's right whenever the box that opens takes over (a New Task, a wider window).
      onFocus={() => setFocused(true)}
      onBlur={e => { if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return; setFocused(false) }}
      // Escape from anywhere in the box that opens (the field or a button) leaves it: it closes when the field is empty and
      // no card is attached. Not while a menu is open (its Escape closes the menu), editing, or dictating.
      onKeyDown={e => {
        if (e.key !== 'Escape' || pop !== null || editing || dictating || !e.currentTarget.contains(e.target as Node)) return
        control?.leave()
        if (!fx || fx.open === true) return
        if (document.activeElement instanceof HTMLElement && e.currentTarget.contains(document.activeElement)) document.activeElement.blur()
      }}
      onDragEnter={e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true) }}
      onDragOver={e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }}
      onDragLeave={e => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
      onDrop={e => { if (!hasFiles(e)) return; e.preventDefault(); endDrag(); takeFiles(Array.from(e.dataTransfer.files)) }}>
      {openKey !== null && !editing && (
        <Suspense fallback={null}>
          <LazyQuestion chatId={openKey} draft={draft} control={question} onAsking={setAsking} toField={toField} />
        </Suspense>
      )}
      {/* Always mounted, so a screen reader hears a question as it arrives. */}
      <div role="status" className="sr-only">{answering ? asking : ''}</div>
      <div role="status" className="sr-only">{said.said}</div>
      {rowsShown && editing && (
        <InputGroupAddon align="block-start" className={NOTE_BAR} {...ADDON}>
          <Icon name="edit" size={15} />
          <b id={editNote} className="min-w-0 flex-1 font-semibold text-foreground">Editing your message</b>
          <Button variant="ghost" size="sm" onClick={cancelEdit} className={cn('-my-1.5 flex-none', phone && TAP)}>Cancel</Button>
        </InputGroupAddon>
      )}
      {rowsShown && noModel && (
        <InputGroupAddon align="block-start" className={NOTE_BAR} {...ADDON}>
          <Icon name="info" size={15} />
          <b className="min-w-0 flex-1 font-semibold text-foreground">{noModel === 'none' ? `${whyNoModel}. An Admin turns one on in Settings.` : `${whyNoModel}.`}</b>{noModel === 'failed' && <Button variant="ghost" size="sm" onClick={() => { agent.retry('models').catch(() => {}); keepFocus() }} className={cn('-my-1.5 flex-none', phone && TAP)}>Retry</Button>}
        </InputGroupAddon>
      )}
      {rowsShown && variant === 'chat' && replyTo && (
        <InputGroupAddon align="block-start" className={NOTE_BAR} {...ADDON}>
          <Icon name="reply" size={15} />
          <b className="font-semibold whitespace-nowrap text-foreground">Replying to Inhouse agent</b>
          <span className="ellipsis min-w-0 flex-1">{replyTo}</span>
          <IconButton icon="close" label="Stop replying" tip={false} size={16} box="icon-sm" onClick={() => patch({ replyTo: null })} className={cn('-my-1.5 flex-none', phone && TAP)} />
        </InputGroupAddon>
      )}
      {rowsShown && (atts.length > 0 || rejected.length > 0) && (
        <InputGroupAddon align="block-start" className="mb-2.5 -ml-1.5 w-auto cursor-default flex-wrap gap-1.5 p-0 font-normal" {...ADDON}>
          {atts.map((a, i) => (
            <AttachmentChip key={a.name + i} icon={a.icon} name={a.name} meta={a.meta} tap={phone} onRemove={() => { if (a.pending !== undefined) dropFile(a.pending); patch({ atts: atts.filter((_, j) => j !== i) }); keepFocus() }} />
          ))}
          {rejected.length > 0 && (
            // One alert for all the rejected files, so a screen reader reads them together once.
            <div role="alert" className="contents">
              {rejected.map((r, i) => (
                <AttachmentChip key={r.name + i} error icon="error" name={r.name} meta={r.reason} tap={phone} onRemove={() => { setRejected(rejected.filter((_, j) => j !== i)); keepFocus() }} />
              ))}
            </div>
          )}
        </InputGroupAddon>
      )}
      {Dictation && control && rowsShown && <Dictation.Row control={control} view={said} onDismiss={() => { control.dismiss(); inputRef.current?.focus() }} />}
      {flexOn && about && (
        // The card the question is about, right over the field. Removing it takes its question out too.
        <InputGroupAddon align="block-start" data-composer-about className="mb-2.5 h-7 cursor-default p-0 font-normal" {...ADDON}>
          <span className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-composer-chip bg-brand-tint pr-1 pl-2.5 text-chip font-medium text-brand-text">
            <Icon name="link" size={12} />
            <span className="ellipsis min-w-0">About: {about}</span>
            <button type="button" aria-label="Remove the card from this question" className="flex size-5.5 flex-none items-center justify-center rounded-sm hover:bg-brand/12"
              onClick={() => { setDraft(''); fx.onClearAbout?.(false); inputRef.current?.focus() }}>
              <Icon name="close" size={11} />
            </button>
          </span>
        </InputGroupAddon>
      )}
      {/* The layer dictation draws the words in sits exactly over the field. The box that opens places both itself. */}
      <div className={flexOn ? 'contents' : 'relative flex w-full flex-none flex-col'}>
        <InputGroupTextarea ref={inputRef} rows={1} value={draft} onChange={e => { setDraft(e.target.value); control?.movedOn() }} readOnly={dictating} onPaste={onPaste} enterKeyHint={touch ? 'enter' : 'send'}
          onFocus={() => setFieldFocused(true)} onBlur={() => setFieldFocused(false)}
          aria-describedby={editing ? editNote : undefined} aria-keyshortcuts={answering ? 'ArrowUp' : undefined}
          // The server takes at most this many characters of own words (ComposerQuestion.tsx says so past it).
          maxLength={answering ? QUESTION_ANSWER_MAX_CHARS : undefined}
          data-scrolled={scrolled || undefined} onScroll={e => setScrolled(e.currentTarget.scrollTop > 0)}
          onKeyDown={e => {
            // Escape leaves editing, the old question untouched.
            if (e.key === 'Escape' && editing) { e.preventDefault(); e.stopPropagation(); cancelEdit(); return }
            if (answering && question.current?.key(e)) return
            // Safari ends an IME composition with a keydown of keyCode 229 and isComposing false: that Enter isn't a send.
            if (e.key !== 'Enter' || e.shiftKey || touch || e.nativeEvent.isComposing || e.keyCode === 229) return
            e.preventDefault()
            // An Enter held since it finished a dictation isn't a send.
            if (!e.repeat) send()
          }}
          placeholder={restNote ? undefined : answering ? 'Something else…' : variant === 'today' && TOOL_KEYS.includes('shopify') ? (phone ? 'Ask about orders, stock or numbers' : 'Ask about orders, stock, refunds or sales') : 'Message Inhouse'}
          aria-label={answering ? 'Something else: your own answer' : variant === 'today' ? 'Ask Inhouse' : 'Message Inhouse'}
          style={fieldStyle}
          className={flexOn ? cn(FLEX_FIELD_PLACE, FLEX_FIELD, FLEX_FIELD_AT[at])
            : cn(FIELD, 'max-h-composer-input resize-none overflow-y-auto rounded-none border-0 bg-transparent p-0 py-(--app-composer-input-pad-y) text-foreground shadow-none outline-0 focus:shadow-none data-scrolled:mask-(--app-composer-fade)')} />
        {Dictation && control && said.layered && <Dictation.Layer control={control} box={flexOn ? groupRef.current : null} open={open} className={flexOn ? cn(FLEX_FIELD_PLACE, FLEX_FIELD_AT[at]) : undefined} style={fieldStyle} />}
      </div>
      {Dictation && control && flexOn && <Dictation.Slot view={said} onDismiss={() => { control.dismiss(); groupRef.current?.querySelector<HTMLElement>('[data-composer-mic]')?.focus() }} />}
      {restNote && (
        <div data-composer-rest-note className="pointer-events-none absolute bottom-4 left-14 flex h-5.5 min-w-0 items-center px-1 text-sm [&_button]:pointer-events-auto" style={{ right: room.fieldRest }}>
          <span role={rejected.length > 0 ? 'alert' : undefined} className={cn('inline-flex h-5.5 max-w-full min-w-0 items-center gap-1 rounded-full pr-0.5 pl-2', rejected.length > 0 ? 'bg-destructive-tint text-destructive-text' : 'bg-accent text-foreground-2')}>
            <Icon name={rejected.length > 0 ? 'error' : atts.length === 1 ? atts[0]!.icon : 'description'} size={13} className="flex-none" /><span className="ellipsis min-w-0">{restLabel}</span>
            <button type="button" aria-label={restRemoveLabel} onClick={() => { if (rejected.length > 0) setRejected([]); else removeAllFiles(); keepFocus() }} className="flex size-4.5 flex-none items-center justify-center rounded-full hover:bg-fill-hover"><Icon name="close" size={11} /></button>
          </span>
        </div>
      )}
      <InputGroupAddon align="block-end" className={flexOn ? cn(FLEX_BAR, 'cursor-default font-normal text-foreground') : BAR} {...ADDON}>
        <input ref={fileRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e: ChangeEvent<HTMLInputElement>) => {
          takeFiles(Array.from(e.target.files ?? []))
          e.target.value = ''
        }} />
        {picksFiles ? <Tip label={recording ? 'Cancel dictation' : 'Upload files'} sub={recording ? undefined : FILE_TYPES} keys={recording ? 'Esc' : undefined}>{plus}</Tip> : <DropdownMenu modal={false} open={pop === 'attach'} onOpenChange={shown => { if (!recording) onOpen('attach')(shown); else if (shown) control?.cancel() }}>
          <Tip label={recording ? 'Cancel dictation' : 'Attach'} keys={recording ? 'Esc' : undefined}>
            <DropdownMenuTrigger asChild>{plus}</DropdownMenuTrigger>
          </Tip>
          <MenuContent {...menuProps} align="start" alignOffset={-8} className={cn(MENU, 'w-menu-attach')}>
            <DropdownMenuItem className={cn(ATTACH_ITEM, 'cursor-pointer')} onSelect={() => fileRef.current?.click()}>
              <AttachRow icon="upload_file" title="Upload files" sub={FILE_TYPES} />
            </DropdownMenuItem>
            {demoStubs && (
              <DropdownMenuItem className={ATTACH_ITEM} onSelect={() => notConnected('Google Drive')}>
                <AttachRow icon="add_to_drive" title="From Google Drive" sub="Sheets, docs and PDFs you can open" />
              </DropdownMenuItem>
            )}
            {attachExample && (
              <DropdownMenuItem className={ATTACH_ITEM} onSelect={() => addAtts([{ name: attachExample.name, meta: attachExample.meta, icon: attachExample.icon }])}>
                <AttachRow icon={attachExample.icon} title={attachExample.label ?? 'A record from your tools'} sub={orderSources} />
              </DropdownMenuItem>
            )}
            {demoStubs && (
              <>
                <DropdownMenuSeparator className="mx-1.5 my-1" />
                <DropdownMenuItem className={ATTACH_ITEM} onSelect={() => addAtts([{ name: `Screenshot of ${PAGE_TITLES[page] ?? 'this page'}`, meta: 'PNG · just now', icon: 'screenshot_region' }])}>
                  <AttachRow icon="screenshot_region" title="Screenshot of this page" sub="Useful when something looks wrong" />
                </DropdownMenuItem>
              </>
            )}
            {slim && (
              <>
                <DropdownMenuSeparator className="mx-1.5 my-1" />
                {toolItems}
                {modes.length > 0 && (
                  <>
                    <DropdownMenuSeparator className="mx-1.5 my-1" />
                    <DropdownMenuLabel className="px-2.5 pt-2 pb-1 text-sm font-normal text-muted-foreground">Model</DropdownMenuLabel>
                    <ModelItems modes={listed} sel={sel} onPick={id => patch({ modelSel: id })} />
                  </>
                )}
              </>
            )}
          </MenuContent>
        </DropdownMenu>}
        {!slim && <DropdownMenu modal={false} open={pop === 'tools'} onOpenChange={onOpen('tools')}>
          <Tip label="Tools">
            <DropdownMenuTrigger asChild>
              <button type="button" data-composer-tools aria-label={toolsName ? `Tools read in this task: ${toolsName}` : 'Tools read in this task'}
                // Hidden in the pill (and with no tools to show): out of reach, so focus and a screen reader skip it.
                inert={toolsHidden || undefined} aria-hidden={toolsHidden || undefined} tabIndex={toolsHidden ? -1 : undefined} style={toolsStyle}
                className={cn('flex min-w-0 items-center rounded-full hover:bg-accent', flexOn
                  ? cn(FLEX_TOOLS, toolsHidden ? 'pointer-events-none translate-y-2 opacity-0' : 'translate-y-0 opacity-100')
                  : 'h-8.5 gap-2.5 pr-2.5 pl-1.5', pop === 'tools' && 'bg-accent')}>
                <span className="flex flex-none">
                  {logosOn.map(k => (
                    <ToolTile key={k} k={k} detail={toolDetail(data, k)} round size={flexOn ? 'stack' : 'sm'} className={flexOn ? 'ring-2 ring-card not-first:-ml-1.5' : '-mr-1.25'} />
                  ))}
                  {moreCount > 0 && (
                    <LogoCount n={moreCount} size={flexOn ? 'stack' : 'sm'} data-testid="tools-more" className={flexOn ? '-ml-1.5 text-stack-count ring-2 ring-card' : 'ml-1.75'} />
                  )}
                </span>
                {/* The label gives way first when the row is tight (768px), so Send stays inside the box (M13). */}
                {showToolsLabel && toolsNote && <>{' '}<span className={cn('ellipsis ml-1 min-w-0 text-xs', attention.length > 0 ? 'font-medium text-warning-text' : 'text-muted-foreground')}>{toolsLabel}</span></>}
              </button>
            </DropdownMenuTrigger>
          </Tip>
          <MenuContent {...menuProps} align="start" alignOffset={-12} className={cn(MENU, 'flex w-menu-tools flex-col overflow-y-hidden')}>
            {toolItems}
          </MenuContent>
        </DropdownMenu>}
        <div className={flexOn ? 'hidden' : 'min-w-0 flex-1'} />
        {Dictation && <Dictation.Foot text={said.foot} />}
        <div className={flexOn ? 'contents' : 'relative flex flex-none items-center'}>
        {!slim && modes.length > 0 && <DropdownMenu modal={false} open={pop === 'model'} onOpenChange={onOpen('model')}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`Model: ${modelLabel}`} data-composer-model
              className={cn('flex flex-none items-center rounded-full text-sm whitespace-nowrap hover:bg-accent', flexOn
                ? cn('absolute h-8.5 gap-0.75 pr-2 pl-2.5 text-foreground-3 composer-morph', FLEX_MODEL_AT[at])
                : 'h-8 gap-1 pr-2 pl-3 text-foreground-2', pop === 'model' && 'bg-accent')}>
              {modelLabel}{flexOn ? <Icon name="expand_more" size={13} /> : <Icon name="expand_more" size={17} className="text-muted-foreground" />}
            </button>
          </DropdownMenuTrigger>
          <MenuContent {...menuProps} align="end" alignOffset={-46} className={cn(MENU, phone ? 'w-menu-mode-phone' : 'w-menu-mode')}>
            <ModelItems modes={listed} sel={sel} onPick={id => patch({ modelSel: id })} />
            <div className="mt-1 border-t border-divider px-2.5 pt-2 pb-1.5 text-xs text-muted-foreground">Admins choose which models the team can use, in Settings.</div>
          </MenuContent>
        </DropdownMenu>}
        {Dictation && <Dictation.Timer view={said} />}
        </div>
        {!slim && (
          <Tip label={said.micLabel} keys={recording ? 'Enter' : undefined}>
            <button type="button" data-composer-mic data-armed={said.armed || undefined} aria-label={said.micLabel} inert={said.row?.kind === 'setup' || undefined} onClick={() => { void dictation.press() }}
              className={flexOn
                ? cn('absolute flex size-9 items-center justify-center rounded-full text-foreground-2 hover:bg-fill-hover composer-morph', FLEX_DICTATE_AT[at])
                : cn(ROUND, 'relative bg-secondary text-foreground-2 hover:bg-fill-hover')}>
              {Dictation ? <Dictation.MicFace view={said} size={flexOn ? 20 : 19} drawn={flexOn} /> : flexOn ? <Icon name="composer_mic" size={20} weight={400} /> : <Icon name="mic" size={19} />}
            </button>
          </Tip>
        )}
        {/* While the answer streams Stop keeps Send's place, and a typed message gets its own button beside it: it
            waits above the box for the answer to end (H8). Editing sends at once, in place of the old question. */}
        {running && canSend && !dictating && (
          <Tip label={editing ? null : 'Send when done'}>
            <InputGroupButton variant={null} size="icon-sm" aria-label={editing ? 'Send' : 'Queue message'} onClick={send} className={cn(ROUND, 'size-9 bg-secondary text-foreground-2 hover:bg-fill-hover')}>
              <Icon name={editing ? 'arrow_upward' : 'schedule_send'} size={19} weight={400} />
            </InputGroupButton>
          </Tip>
        )}
        {running ? (
          <InputGroupButton variant={null} size="icon-sm" data-composer-send aria-label="Stop" onClick={() => stopRun()} className={cn(SEND, flexOn && cn(FLEX_SEND, FLEX_SEND_AT[at]), STOP)}>
            <Icon name="stop" size={19} weight={400} fill />
          </InputGroupButton>
        ) : (
          <Tip label={whyNoModel || null}>
            <InputGroupButton variant="default" size="icon-sm" data-composer-send aria-label={whyNoModel ? `Send, ${whyNoModel}` : answering ? 'Send your answer' : 'Send'} onClick={send} disabled={!canSend || dictating} className={cn(SEND, flexOn && cn(FLEX_SEND, FLEX_SEND_AT[at], !noModel && 'disabled:pointer-events-none'))}>
              <Icon name="arrow_upward" size={flexOn ? 16 : 19} weight={400} />
            </InputGroupButton>
          </Tip>
        )}
      </InputGroupAddon>
    </InputGroup>
  )
}

/** The model choices, in the model menu and, on a phone, in "+". */
function ModelItems({ modes, sel, onPick }: { modes: { id: string; label: string; model: string; sub: string; on?: boolean }[]; sel: string; onPick: (id: string) => void }) {
  return (
    <DropdownMenuRadioGroup aria-label="Model" value={sel} onValueChange={onPick}>
      {modes.map(m => (
        <DropdownMenuRadioItem key={m.id} value={m.id} disabled={m.on === false} className={cn(OWN_MARK, 'py-2')}>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-medium">{m.label}</span>
            <span className="block text-xs text-muted-foreground">{m.on === false ? `${m.model} · Switched off by your Admin` : `${m.model} · ${m.sub}`}</span>
          </span>
          {sel === m.id && <Icon name="check" size={18} className="text-foreground" />}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  )
}

function AttachRow({ icon, title, sub }: { icon: string; title: string; sub: string }) {
  return (
    <>
      <span className="flex size-8 flex-none items-center justify-center rounded-lg bg-accent"><Icon name={icon} size={18} /></span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block text-base font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{sub}</span>
      </span>
    </>
  )
}

/**
 * The composer's empty box at rest, for the shell's frame on a reload: the same box, field height and bar as `Composer`,
 * with attach and Send as quiet circles. No draft, no tools and no placeholder: none of the saved session shows until
 * the member is known (state/store-session.ts).
 */
export function ComposerFrame({ variant, flex = false }: { variant: 'today' | 'chat'; flex?: boolean }) {
  // New Task's box that opens is held open: the frame is that 110px box, with + and Send where they'll be.
  if (flex && !window.matchMedia(PHONE_QUERY).matches) {
    return (
      <InputGroup aria-hidden="true" data-composer-frame className={cn(FLEX_BOX, FLEX_VARIANT_BOX[variant], 'h-27.5 rounded-composer-open border-input pb-24 shadow-float')}>
        <span className={cn('absolute rounded-full border', FLEX_PLUS_AT.open)} />
        <span className={cn('absolute size-9 rounded-full bg-fill-strong', FLEX_SEND_AT.open)} />
      </InputGroup>
    )
  }
  return (
    <InputGroup aria-hidden="true" data-composer-frame className={cn(BOX, VARIANT_BOX[variant])}>
      <div className={FIELD}>{'\u00a0'}</div>
      <InputGroupAddon align="block-end" className={BAR}>
        <span className={cn(ROUND, 'bg-secondary')} />
        <span className="min-w-0 flex-1" />
        <span className={cn(SEND, 'bg-fill-strong')} />
      </InputGroupAddon>
    </InputGroup>
  )
}
