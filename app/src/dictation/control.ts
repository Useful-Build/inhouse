// One composer's dictation: the press, the recording, the text landing, and setting the model up the first time.
import { flushSync } from 'react-dom'
import { agent } from '../agent'
import { holdReload } from '../release'
import { useUi } from '../state/store'
import type { DictationEngine, Listening } from './engine'
import { FieldLayer } from './field-layer'
import { fadeRow, flyMic, morphBox } from './mic-flight'
import { closeMicrophone, COULD_NOT, microphonePermission, microphoneProblem, openMicrophone } from './microphone'
import { ALMOST_MS, CAP_MS, fitText, hintFor, LAST_MS, NO_SEND_MS, NOBODY_MS, READY_WAITING, startsByItself, timerFor, VOICE } from './rules'
import { COULD_NOT_START, IDLE_VIEW, type DictationHost, type DictationView, type Problem, type SetupStep } from './view'

const NOTHING_HEARD = "Didn't hear anything. Try again, a little closer to the microphone."
const CANNOT_RUN = "This browser can't run dictation. Use a current Chrome or Edge."
const OFFLINE_FIRST = "You're offline. Connect to the internet once to set up dictation."
const READY_MS = 850
const READY_NOTE_MS = 7_000
const CAPPED_NOTE_MS = 4_000
const TICK_MS = 100
/** The level follows a voice up fast and down slowly, so the trace reads as speech and not as noise. */
const RISE_MS = 35
const FALL_MS = 110

/** The composer that asked for the model, while it's on the page: it says when the model is ready. With none, a toast does. */
let asker: DictationControl | null = null
const askFor = (control: DictationControl): void => { asker = control }
const controls = new Set<DictationControl>()
let engine: Promise<DictationEngine> | null = null

/** One engine for the page. The first call also starts telling every composer how the download goes. */
export function theEngine(): Promise<DictationEngine> {
  engine ??= agent.dictation().then(e => {
    let was = e.status().state
    e.subscribe(() => {
      const { state } = e.status()
      const finished = state === 'ready' && was === 'open'
      was = state
      // Read first: the composer that asked lets go of it as it hears.
      const nobody = asker === null
      for (const control of controls) control.modelChanged(finished && control === asker)
      if (finished && nobody) useUi.getState().showToast('Dictation is ready')
    })
    return e
  }).catch((e: unknown) => { engine = null; throw e })
  return engine
}

export class DictationControl {
  private now: DictationView = IDLE_VIEW
  private readonly listeners = new Set<() => void>()
  private readonly host: DictationHost
  /** Set once the engine is here. */
  private engine: DictationEngine | null = null
  private listening: Listening | null = null
  private layer: FieldLayer | null = null
  private ink: HTMLElement | null = null
  private readonly inkSize = new ResizeObserver(() => this.measureInk())
  /** Goes up whenever what was running is over: an answer that comes later is dropped. */
  private turn = 0
  private scope: string | null = null
  private selection = { start: 0, end: 0 }
  private startedAt = 0
  private level = 0
  private drawnAt = 0
  private heard = false
  private byItself = false
  /** "Start talking" stands beside the trace. A resting pill says it in its own line instead. */
  private cued = false
  private capped = false
  /** The field is changing because the text is landing in it, not because they typed. */
  private landing = false
  private frame = 0
  private tick: ReturnType<typeof setInterval> | undefined
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private release: (() => void) | null = null
  private gone = false

  constructor(host: DictationHost) {
    this.host = host
    controls.add(this)
    document.addEventListener('pointerdown', this.pressedOutside, true)
    // A composer that comes to the page while the model downloads shows it on its mic.
    void theEngine().then(e => { if (!this.gone) { this.engine = e; this.modelChanged(false) } }, () => {})
  }

  view = (): DictationView => this.now
  subscribe = (changed: () => void): (() => void) => { this.listeners.add(changed); return () => { this.listeners.delete(changed) } }
  private set(change: Partial<DictationView>): void {
    this.now = { ...this.now, ...change }
    for (const changed of this.listeners) changed()
  }
  private later(name: string, ms: number, act: () => void): void {
    clearTimeout(this.timers.get(name))
    this.timers.set(name, setTimeout(act, ms))
  }
  private forget(...names: string[]): void { for (const name of names) clearTimeout(this.timers.get(name)) }

  get busy(): boolean { return this.now.phase !== 'idle' }

  /** The layer's words (ui.tsx mounts them with the first view that needs them). */
  setInk = (ink: HTMLElement | null): void => {
    this.inkSize.disconnect()
    this.ink = ink
    if (ink) this.inkSize.observe(ink)
  }
  private measureInk(): void {
    const height = this.layer?.height ?? 0
    if (height !== this.now.inkHeight) this.set({ inkHeight: height })
  }

  // ---------- the press ----------

  async press(): Promise<void> {
    if (this.now.phase === 'recording') { void this.finish(); return }
    if (this.busy) return
    this.clearProblem()
    const turn = ++this.turn
    const scope = this.host.scope()
    try {
      this.engine = await theEngine()
      if (this.engine.canRun()) await this.engine.ready()
    } catch (e) {
      console.error(e)
      if (turn === this.turn) this.problem({ text: COULD_NOT_START, plain: false })
      return
    }
    // The first check for the model takes a moment, and they may be in another conversation by now.
    if (turn !== this.turn || this.host.scope() !== scope) return
    if (!this.engine.canRun()) { this.problem({ text: CANNOT_RUN, plain: false }); return }
    const { state } = this.engine.status()
    if (state === 'ready') { await this.record(false); return }
    if (state === 'none' && !navigator.onLine) { this.problem({ text: OFFLINE_FIRST, plain: false }); return }
    for (const other of controls) if (other !== this) other.closePanel()
    askFor(this)
    this.setUp(state === 'none' ? 'ask' : state)
    // The mic they pressed is in the panel now, so the keyboard goes there too.
    this.host.box()?.querySelector<HTMLElement>('[data-dictation-first]')?.focus({ preventScroll: true })
  }

  private async record(byItself: boolean): Promise<void> {
    const turn = ++this.turn
    for (const other of controls) if (other !== this && other.busy) void other.finish()
    // The last text may still be writing itself in: what ends that would take this recording's trace away.
    this.unlayer()
    this.scope = this.host.scope()
    this.set({ phase: 'asking', armed: false, waiting: false, foot: null, slot: null, said: '' })
    this.listenForKeys(true)
    this.release = holdReload()
    let listening: Listening
    try {
      listening = await this.engine!.listen(() => { if (turn === this.turn) void this.finish() })
    } catch (e) {
      if (turn !== this.turn) return
      this.over()
      this.problem({ text: microphoneProblem(e), plain: false })
      return
    }
    if (turn !== this.turn) { listening.cancel(); return }
    this.listening = listening
    this.byItself = byItself
    this.heard = false
    this.capped = false
    this.level = 0
    this.startedAt = this.drawnAt = performance.now()
    const field = this.host.field()
    const value = this.host.value()
    // The caret's place counts when the person put it there: with nothing typed and no focus, text goes at the end.
    const placed = field !== null && (document.activeElement === field || value !== '')
    this.selection = placed ? { start: field.selectionStart, end: field.selectionEnd } : { start: value.length, end: value.length }
    const atRest = this.host.flex() && !this.host.open()
    this.cued = byItself && !atRest && this.selection.end === value.length
    const hint = hintFor({ ms: 0, heard: false, byItself, cued: this.cued })
    flushSync(() => this.set({
      phase: 'recording', layered: true, timer: timerFor(0), lastTen: null, micLabel: 'Finish',
      slot: atRest ? { kind: 'hint', text: hint, traced: true } : null, foot: hint, said: 'Recording. Press Enter to finish, Escape to cancel.',
    }))
    if (this.ink) {
      this.layer = new FieldLayer(this.ink, value, this.selection.start, this.selection.end)
      this.layer.turn(true, this.startedAt)
      if (this.cued) this.layer.startCue('Start talking')
      if (field) this.ink.parentElement!.scrollTop = field.scrollTop
      this.measureInk()
    }
    this.host.box()?.querySelector<HTMLElement>('[data-composer-mic]')?.focus({ preventScroll: true })
    // The clock keeps time in a tab at the back, where nothing is drawn.
    this.tick = setInterval(() => this.keepTime(), TICK_MS)
    this.frame = requestAnimationFrame(this.draw)
  }

  private readonly draw = (at: number): void => {
    const ms = Math.min(120, Math.max(0, at - this.drawnAt))
    this.drawnAt = at
    const goal = this.now.phase === 'recording' ? this.listening?.level() ?? 0 : 0
    this.level += (goal - this.level) * (1 - Math.exp(-ms / (goal > this.level ? RISE_MS : FALL_MS)))
    this.layer?.draw(this.level, at)
    if (this.now.layered) this.frame = requestAnimationFrame(this.draw)
  }

  private keepTime(): void {
    if (this.now.phase !== 'recording') return
    if (this.host.scope() !== this.scope) { this.cancel(); return }
    const ms = performance.now() - this.startedAt
    if (ms >= CAP_MS) { this.capped = true; void this.finish(); return }
    if (!this.heard && (this.listening?.level() ?? 0) > VOICE) { this.heard = true; this.layer?.dropCue() }
    if (this.byItself && !this.heard && ms > NOBODY_MS) { this.cancel(); this.waitForPress(); return }
    const text = hintFor({ ms, heard: this.heard, byItself: this.byItself, cued: this.cued })
    const { slot } = this.now
    const change = {
      timer: timerFor(ms), lastTen: ms >= LAST_MS ? (CAP_MS - ms) / (CAP_MS - LAST_MS) : null, foot: text,
      slot: slot?.kind === 'hint' ? { ...slot, text } : slot,
    }
    if (change.timer !== this.now.timer || change.lastTen !== this.now.lastTen || text !== this.now.foot) this.set(change)
  }

  // ---------- the text ----------

  private async finish(): Promise<void> {
    if (this.now.phase !== 'recording' || !this.listening) return
    const { turn, listening } = this
    // On Today's pill the text will need the room, so the box opens now and the wait goes into that move.
    const grows = this.host.flex() && !this.host.open() && this.heard
    this.layer?.dropCue()
    this.layer?.turn(false, performance.now())
    this.set({ phase: 'finishing', held: grows, slot: null, foot: null, lastTen: null, micLabel: 'Dictate' })
    this.later('almost', ALMOST_MS, () => {
      this.layer?.waiting(true)
      const atRest = this.host.flex() && !this.host.open()
      const text = this.engine!.slow() ? 'Dictation is slower in this browser' : 'Almost there'
      this.set({ foot: text, slot: atRest ? { kind: 'hint', text, traced: false } : null })
    })
    let text: string
    try {
      text = (await listening.finish()).trim()
    } catch (e) {
      if (turn !== this.turn) return
      console.error(e)
      this.over()
      this.problem({ text: COULD_NOT, plain: false })
      return
    }
    if (turn !== this.turn) return
    if (this.host.scope() !== this.scope) { this.cancel(); return }
    if (text === '') { this.over(); this.problem({ text: NOTHING_HEARD, plain: true }); return }
    this.land(text)
  }

  /** The field holds the text, the caret and focus before anything moves, so typing never waits for the animation. */
  private land(said: string): void {
    const { start, end } = this.selection
    const fitted = fitText(this.host.value(), said, start, end, this.host.names())
    this.stopRunning()
    const field = this.host.field()
    // Focus first, so a box that focus holds open doesn't start to close as the phase ends.
    field?.focus({ preventScroll: true })
    // An insert into a read-only field does nothing, and the field is read-only until this has rendered.
    flushSync(() => this.set({ phase: 'idle', slot: null, foot: this.capped ? 'Stopped at one minute' : null, said: `${this.capped ? 'Stopped at one minute. ' : ''}Text added.` }))
    // A dialog that holds focus (search opened as the text came) keeps it: the text goes to the draft below, never into the dialog.
    if (field && document.activeElement === field) {
      field.setSelectionRange(start, end)
      this.landing = true
      // An edit of the browser's own is the only kind its Undo takes back. The composer hears of it as typing.
      try { document.execCommand('insertText', false, fitted.value.slice(start, fitted.value.length - (field.value.length - end))) } finally { this.landing = false }
    }
    // The browser cuts an insert at the field's length limit. Nothing they said is dropped: the composer says it's too long.
    if (field?.value !== fitted.value) flushSync(() => this.host.set(fitted.value))
    field?.setSelectionRange(fitted.caret, fitted.caret)
    this.set({ held: false })
    this.holdEnterAWhile()
    if (this.capped) this.later('foot', CAPPED_NOTE_MS, () => this.set({ foot: null }))
    if (!this.layer) { this.unlayer(); return }
    const ms = this.layer.write(fitted.text)
    this.measureInk()
    for (const event of ['keydown', 'pointerdown', 'paste']) field?.addEventListener(event, this.unlayer, { capture: true })
    this.later('unlayer', ms + 40, this.unlayer)
  }

  /** The real field shows again. */
  private readonly unlayer = (): void => {
    this.forget('unlayer')
    const field = this.host.field()
    for (const event of ['keydown', 'pointerdown', 'paste']) field?.removeEventListener(event, this.unlayer, { capture: true })
    if (!this.now.layered) return
    cancelAnimationFrame(this.frame)
    if (field && this.ink) field.scrollTop = this.ink.parentElement!.scrollTop
    this.layer?.clear()
    this.layer = null
    this.set({ layered: false, inkHeight: 0 })
  }

  cancel(): void {
    if (!this.busy) return
    const { layered } = this.now
    this.listening?.cancel()
    this.stopRunning()
    const field = this.host.field()
    const wasOpen = this.host.open() && !this.now.held
    this.layer?.close(performance.now())
    flushSync(() => this.set({ phase: 'idle', held: false, slot: null, foot: null, lastTen: null, micLabel: this.idleLabel(), said: 'Dictation cancelled' }))
    if (wasOpen && field && layered) {
      field.focus({ preventScroll: true })
      field.setSelectionRange(this.selection.start, this.selection.end)
    }
    if (layered) this.later('unlayer', 260, this.unlayer)
  }

  /** Ends a dictation that has no text to land. */
  private over(): void {
    this.stopRunning()
    flushSync(() => this.set({ phase: 'idle', held: false, slot: null, foot: null, lastTen: null, micLabel: this.idleLabel() }))
    this.unlayer()
    // Focus is still on the mic, which a second Enter would press.
    this.holdEnterAWhile()
  }
  private stopRunning(): void {
    this.turn++
    this.listening = null
    clearInterval(this.tick)
    this.forget('almost')
    this.listenForKeys(false)
    this.release?.()
    this.release = null
  }

  /** A quick second Enter, or one still held, does nothing. */
  private holdEnterAWhile(): void {
    window.addEventListener('keydown', this.holdEnter, true)
    this.later('enter', NO_SEND_MS, () => window.removeEventListener('keydown', this.holdEnter, true))
  }
  private readonly holdEnter = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
    e.preventDefault()
    e.stopPropagation()
    if (e.repeat) this.holdEnterAWhile()
  }
  /** Ahead of the field, wherever focus is, so Enter can't send. */
  private listenForKeys(on: boolean): void { window[on ? 'addEventListener' : 'removeEventListener']('keydown', this.key as EventListener, true) }
  private readonly key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.cancel() }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void this.finish() }
  }

  // ---------- what went wrong ----------

  private problem(problem: Problem): void {
    if (problem.plain) this.set({ said: problem.text })
    if (this.host.flex() && !this.host.open()) this.set({ slot: { kind: 'problem', problem } })
    else this.setRow({ kind: 'problem', problem })
  }
  private clearProblem(): void {
    if (this.now.slot?.kind === 'problem') this.set({ slot: null })
    if (this.now.row?.kind === 'problem') this.setRow(null)
  }
  dismiss(): void { this.clearProblem() }

  /**
   * They typed or sent something: the field shows it, whatever the bar was saying has been read, and dictation no longer
   * starts by itself. Called once the draft has the change: a render before that puts the old draft back in the field.
   */
  movedOn(): void {
    if (this.landing) return
    if (!this.busy) this.unlayer()
    this.clearProblem()
    if (this.now.foot !== null && !this.busy) this.set({ foot: null })
    if (!this.now.waiting) return
    this.set({ waiting: false })
    if (this.now.row?.kind === 'setup' && this.now.row.step === 'go') this.waitForPress()
  }

  // ---------- the first time ----------

  private get panel(): SetupStep | null { return this.now.row?.kind === 'setup' ? this.now.row.step : null }

  private setRow(row: DictationView['row']): void {
    const box = this.host.box()
    const wasUp = this.panel !== null
    const isUp = row?.kind === 'setup'
    const from = box?.offsetHeight ?? 0
    if (box && row === null) {
      fadeRow(box)
      // A focused button that's taken away sends no blur, and the box would stay open for a focus that's gone.
      const pressed = document.activeElement
      if (pressed instanceof HTMLElement && pressed.closest('[data-dictation-row]')) pressed.blur()
    }
    flushSync(() => this.set({ row }))
    if (!box) return
    if (!this.host.flex()) morphBox(box, from)
    if (wasUp !== isUp) flyMic(box, { up: isUp, flex: this.host.flex(), open: this.host.open(), intoCheck: this.now.waiting && !isUp })
  }
  private setUp(step: SetupStep): void { this.setRow({ kind: 'setup', step }) }
  private closePanel(): void { if (this.panel !== null) this.setRow(null) }

  notNow(): void {
    this.closePanel()
    if (asker === this) asker = null
  }

  /** "Download and start", and "Try again". The browser asks for the microphone now, so nothing interrupts the start later. */
  async getModel(): Promise<void> {
    const turn = ++this.turn
    // From the press: whatever they type after it, even while the browser asks, means they've moved on.
    this.set({ waiting: true })
    this.host.field()?.focus({ preventScroll: true })
    if ((await microphonePermission()) !== 'granted' && turn === this.turn) this.setUp('permission')
    try {
      closeMicrophone(await openMicrophone())
    } catch (e) {
      if (turn !== this.turn) return
      this.set({ waiting: false })
      this.closePanel()
      this.problem({ text: microphoneProblem(e), plain: false })
      return
    }
    if (turn !== this.turn) return
    this.engine!.download()
  }

  cancelSetUp(): void {
    this.turn++
    this.set({ waiting: false })
    this.engine!.cancelDownload()
    this.closePanel()
    this.host.field()?.focus({ preventScroll: true })
  }

  modelChanged(finished: boolean): void {
    if (!this.engine) return
    const { state, share, left } = this.engine.status()
    const kind = state === 'down' || state === 'open' ? 'going' : state === 'offline' ? 'waiting' : state === 'failed' || state === 'full' ? 'stopped' : null
    this.set({ share, left, ring: kind && { kind, share } })
    if (!this.busy) this.set({ micLabel: this.idleLabel() })
    if (finished) { void this.modelReady(); return }
    // The panel follows the download, once the microphone question is out of the way.
    if (this.panel === null || this.panel === state || this.panel === 'go') return
    if (state !== 'none' && state !== 'ready') this.setUp(state)
  }

  private idleLabel(): string {
    const status = this.engine?.status()
    const percent = Math.floor((status?.share ?? 0) * 100)
    switch (status?.state) {
      case 'down': return `Setting up, ${percent}%`
      case 'open': return 'Almost ready'
      case 'offline': return `Setup paused, ${percent}%`
      case 'failed': case 'full': return 'Setup stopped'
      default: return 'Dictate'
    }
  }

  private async modelReady(): Promise<void> {
    asker = null
    const turn = ++this.turn
    this.set({ said: 'Dictation is ready' })
    const microphone = await microphonePermission()
    if (turn !== this.turn) return
    const go = (): boolean => startsByItself({ panelOpen: this.panel !== null, typed: !this.now.waiting, inFront: !document.hidden, microphone })
    if (!go()) { this.waitForPress(); return }
    this.setUp('go')
    this.later('go', READY_MS, () => {
      if (turn !== this.turn) return
      // Asked again: they may have typed or left while it said "Ready".
      if (!go()) { this.waitForPress(); return }
      this.closePanel()
      void this.record(true)
    })
  }

  /** Set up, but they're typing or gone: the mic waits, tinted, and an open box says so. */
  private waitForPress(): void {
    this.forget('go')
    this.closePanel()
    this.set({ armed: true, waiting: false, foot: READY_WAITING })
    this.later('foot', READY_NOTE_MS, () => { if (this.now.foot === READY_WAITING) this.set({ foot: null }) })
  }

  /** A press outside Today's box closes the panel. The download carries on, shown on the mic. */
  private readonly pressedOutside = (e: PointerEvent): void => {
    if (this.host.flex() && !this.host.box()?.contains(e.target as Node)) this.leave()
  }
  /** The composer shows another conversation now. Nothing they asked for in the last one opens a microphone in this one. */
  moved(): void {
    if (this.now.phase === 'asking') this.cancel()
    this.leave()
  }
  /** They turned to something else while the panel was up. */
  leave(): void {
    if (this.panel === null) return
    this.set({ waiting: false })
    if (this.panel === 'go') this.waitForPress()
    else this.closePanel()
  }

  /** The composer left the page. */
  dispose(): void {
    this.gone = true
    if (this.busy) { this.listening?.cancel(); this.stopRunning() }
    this.turn++
    cancelAnimationFrame(this.frame)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.layer?.clear()
    this.inkSize.disconnect()
    document.removeEventListener('pointerdown', this.pressedOutside, true)
    window.removeEventListener('keydown', this.holdEnter, true)
    controls.delete(this)
    if (asker === this) asker = null
  }
}
