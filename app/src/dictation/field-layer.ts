// The layer over the composer's field while someone dictates. A textarea can't draw a trace inside its text or uncover
// one word at a time, so this draws the field's own words at the same size and wrap: the draft before the caret, the
// caret (open, it's the voice trace), the draft after it. The textarea under it stays the real field throughout.
import { bezier, hiddenRight, whenWritten, wipedLeft, writePath, WRITE_CURVE, type CaretPoint } from './write-path'

const BARS = 7
const PITCH = 5
const BAR_MS = 60
const CARET_HEIGHT = 18
const TRACE_WIDTH = (BARS - 1) * PITCH + 2
const OPEN_MS = 240
const CLOSE_MS = 180
const MORPH = 'cubic-bezier(.2, .8, .2, 1)'
/** The same curve, for the trace, which is drawn frame by frame. */
const ease = bezier(0.2, 0.8, 0.2, 1)
/** With reduced motion the trace keeps one shape and only its strength follows the voice. */
const CALM_SHAPE = [6, 10, 15, 9, 13, 18, 11]
const NO_SPACE_BEFORE = /^[\s.,;:!?)]/

const calm = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const span = (className: string, text = ''): HTMLSpanElement => {
  const el = document.createElement('span')
  el.className = className
  el.textContent = text
  return el
}

export class FieldLayer {
  private readonly head = span('dictation-head')
  private readonly bars = Array.from({ length: BARS }, () => document.createElement('i'))
  private readonly tail: HTMLSpanElement[] = []
  private readonly moves = new Map<Element, Animation>()
  private selected: HTMLSpanElement | null = null
  private selectedSpace: Text | null = null
  private cue: HTMLSpanElement | null = null
  private open = false
  /** Where the caret is between closed (0) and open (1), eased in `draw`. */
  private turnedAt = 0
  private heights: number[] = []
  private lastBar = 0
  private readonly ink: HTMLElement
  private readonly draft: string

  /** `ink` holds the words; its parent scrolls. The selection from `start` to `end` stays marked until text replaces it. */
  constructor(ink: HTMLElement, draft: string, start: number, end: number) {
    this.ink = ink
    this.draft = draft
    const before = draft.slice(0, start)
    const selection = draft.slice(start, end)
    const after = draft.slice(end)
    this.head.append(...this.bars)
    ink.replaceChildren(before + (before !== '' && !/\s$/.test(before) ? ' ' : ''))
    if (selection !== '') {
      this.selected = span('dictation-word dictation-selected', selection)
      this.selectedSpace = document.createTextNode(' ')
      ink.append(this.selected, this.selectedSpace)
    }
    ink.append(this.head)
    if (after !== '' && !NO_SPACE_BEFORE.test(after)) ink.append(' ')
    for (const part of after.split(/(\s+)/)) {
      if (part === '') continue
      if (/^\s/.test(part)) { ink.append(part); continue }
      const word = span('dictation-word', part)
      this.tail.push(word)
      ink.append(word)
    }
  }

  get height(): number { return this.ink.offsetHeight }

  /** Opens the caret into the trace, or closes the trace into the caret. The draft after it parts or closes up. */
  turn(open: boolean, now: number): void {
    if (open === this.open) return
    this.open = open
    this.turnedAt = now
    const from = this.places()
    this.head.dataset.open = String(open)
    this.head.style.width = `${open ? TRACE_WIDTH : 0}px`
    this.slide(from, open ? OPEN_MS : CLOSE_MS, MORPH, 0)
  }

  /** "Start talking", beside the trace, until a voice is heard. Only where the draft ends at the caret. */
  startCue(text: string): void {
    if (this.tail.length > 0) return
    this.cue = span('dictation-cue', text)
    this.ink.append(this.cue)
    this.cue.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: calm() ? 0 : 160, easing: 'ease', fill: 'backwards' })
  }
  dropCue(): void {
    const { cue } = this
    this.cue = null
    if (!cue) return
    if (calm()) { cue.remove(); return }
    cue.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease', fill: 'forwards' }).onfinish = () => cue.remove()
  }

  /** The caret breathes: the text is taking a moment. */
  waiting(on: boolean): void { this.head.toggleAttribute('data-waiting', on) }

  /** One frame of the trace. Each bar is 60 ms of voice, the newest on the right. */
  draw(level: number, now: number): void {
    if (calm()) {
      this.bars.forEach((bar, i) => {
        bar.style.transform = `translateX(${this.open ? i * PITCH : 0}px)`
        bar.style.height = `${this.open ? CALM_SHAPE[i]! : CARET_HEIGHT}px`
        bar.style.opacity = String(this.open ? 0.3 + 0.7 * Math.round(level * 4) / 4 : i === 0 ? 1 : 0)
      })
      return
    }
    const turned = ease(Math.min(1, (now - this.turnedAt) / (this.open ? OPEN_MS : CLOSE_MS)))
    const openness = this.open ? turned : 1 - turned
    if (this.open && now - this.lastBar > 400) this.lastBar = now
    while (this.open && now - this.lastBar >= BAR_MS) {
      this.lastBar += BAR_MS
      this.heights = [...this.heights, level].slice(-(BARS + 2))
    }
    const between = this.open ? Math.min(1, (now - this.lastBar) / BAR_MS) : 0
    this.bars.forEach((bar, i) => {
      const newest = i === BARS - 1
      const at = this.heights.length - (BARS - 1) + i
      const old = this.heights[at] ?? 0
      const next = i === BARS - 2 ? level : this.heights[at + 1] ?? 0
      const voice = newest ? level : old + (next - old) * between
      const height = 3 + 15 * voice ** 0.85
      const strength = 0.4 + 0.6 * i / (BARS - 1)
      bar.style.transform = `translateX(${(i * PITCH * openness).toFixed(2)}px)`
      bar.style.height = `${(CARET_HEIGHT + (height - CARET_HEIGHT) * openness).toFixed(1)}px`
      bar.style.opacity = (i === 0 ? strength + (1 - strength) * (1 - openness) : strength * openness).toFixed(2)
    })
  }

  /**
   * The caret writes the text in: it runs from where it is to the end of the new text, and each word shows behind it.
   * The rest of the draft stays just ahead of it, as when typing. Answers how long that takes. The real field already
   * holds all of it.
   */
  write(text: string): number {
    const from = this.places()
    const { head } = this
    this.waiting(false)
    head.dataset.landed = ''
    const ghost = this.liftSelection()
    const words = text.split(/\s+/).map((word, i, all) => {
      const el = span('dictation-word', word)
      head.before(el)
      if (i < all.length - 1) head.before(' ')
      return el
    })
    this.moves.get(head)?.cancel()
    if (calm()) {
      for (const word of words) word.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease' })
      ghost?.remove()
      this.slide(from, 0, MORPH, 0)
      return 140
    }
    const boxes = words.map(el => ({ left: el.offsetLeft, right: el.offsetLeft + el.offsetWidth, top: el.offsetTop }))
    const path = writePath(boxes)
    const lastTop = path.tops.at(-1)!
    const timing = { duration: path.ms, easing: 'linear', fill: 'backwards' as const }
    const along = (frame: (p: CaretPoint) => Keyframe): Keyframe[] => path.points.map(p => ({ offset: p.offset, ...frame(p) }))
    const homeX = head.offsetLeft
    this.moves.set(head, head.animate(along(p => ({ transform: `translate(${(p.x - homeX).toFixed(1)}px, ${path.tops[p.line]! - lastTop}px)` })), timing))
    words.forEach((el, i) => el.animate(along(p => ({ clipPath: `inset(-4px ${hiddenRight(boxes[i]!, path.lineOf[i]!, p).toFixed(1)}px -4px -2px)` })), timing))
    if (ghost) {
      const { offsetLeft: left, offsetTop: top, offsetWidth: width } = ghost
      const line = path.tops.findIndex(t => Math.abs(t - top) < 4)
      if (line >= 0) ghost.animate(along(p => ({ clipPath: `inset(-4px -2px -4px ${wipedLeft(left, width, line, p).toFixed(1)}px)` })), { ...timing, fill: 'forwards' })
      ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease', fill: 'forwards' }).onfinish = () => ghost.remove()
    }
    const late = path.ms * whenWritten(0.92)
    this.slide(from, path.ms, WRITE_CURVE, late)
    this.scrollToCaret()
    return Math.max(path.ms, late + 160)
  }

  /** The trace closes for good, on a cancel. With no draft around it, the caret goes too. */
  close(now: number): void {
    this.dropCue()
    this.waiting(false)
    this.turn(false, now)
    this.head.dataset.landed = ''
    if (this.draft === '') this.head.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease', fill: 'forwards' })
  }

  clear(): void {
    for (const move of this.moves.values()) move.cancel()
    this.ink.replaceChildren()
  }

  scrollToCaret(): void {
    const view = this.ink.parentElement!
    const bottom = this.head.offsetTop + 26
    if (bottom > view.clientHeight || view.scrollTop > 0) view.scrollTop = Math.max(0, bottom - view.clientHeight + 4)
  }

  /** The selected words leave the flow, so the new text can take their place while the caret wipes them. */
  private liftSelection(): HTMLSpanElement | null {
    const { selected } = this
    if (!selected) return null
    const ghost = span('dictation-ghost', selected.textContent)
    ghost.style.left = `${selected.offsetLeft}px`
    ghost.style.top = `${selected.offsetTop}px`
    selected.remove()
    this.selectedSpace?.remove()
    this.selected = null
    this.ink.append(ghost)
    return ghost
  }

  /** Where the caret and the words after it are drawn right now, mid-move included. */
  private places(): Map<HTMLElement, { x: number; y: number }> {
    return new Map([this.head, ...this.tail].map(el => [el, { x: el.offsetLeft + new DOMMatrixReadOnly(getComputedStyle(el).transform).m41, y: el.offsetTop }]))
  }

  /** Moves the words after the caret from where they were to where they are now. One pushed to another line fades in there. */
  private slide(from: Map<HTMLElement, { x: number; y: number }>, ms: number, easing: string, fadeAfter: number): void {
    const still = calm()
    for (const [el, was] of from) {
      if (el === this.head) continue
      this.moves.get(el)?.cancel()
      const dx = was.x - el.offsetLeft
      if (Math.abs(was.y - el.offsetTop) > 3) this.moves.set(el, el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: still ? 140 : 160, delay: still ? 0 : fadeAfter, easing: 'ease', fill: 'backwards' }))
      else if (!still && ms > 0 && Math.abs(dx) > 0.5) this.moves.set(el, el.animate([{ transform: `translateX(${dx.toFixed(1)}px)` }, { transform: 'none' }], { duration: ms, easing }))
    }
  }
}
