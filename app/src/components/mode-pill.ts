// The mode picker's pill: where it is, how it gets to the picked word, and the glass it turns to on the way. At rest it's
// a plain element over real text and nothing draws. While it's held or moving, a canvas over the same spot shows the
// words and the track bent through it, and it turns plain again as it lands. With less motion on, the pill is simply
// where it belongs and there's never any glass.

/** The switch's measurements, in CSS pixels: a word's width (and the pill's), the track's height and the room round the words. */
const WORD = 78, TRACK = 34, INSET = 3
/** Room round the track for the lifted pill and its shadow. */
const ROOM = 20
/** The drawing's pixels to a CSS pixel: the glass magnifies, so it's drawn sharper than the screen. */
const SHARP = 3
/** How far a press may wander and still be a click on a word. */
const SLOP = 3

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
const ease = (t: number) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x) }
/** The middle of word `i`, from the track's left. */
const middle = (i: number) => INSET + WORD / 2 + i * WORD

/** `at`: which word it's over, in words (1.5 is halfway). `over`: px it's pulled past an end. `glass`: 0 plain, 1 clear. */
export interface Pill { at: number; speed: number; over: number; glass: number }
export const restingAt = (i: number): Pill => ({ at: i, speed: 0, over: 0, glass: 0 })

/** Moves the pill on by `seconds` towards word `to`. True once it has landed and is plain again. */
export function step(p: Pill, seconds: number, to: number, hold: { held: boolean; dragged: boolean }): boolean {
  if (hold.dragged) p.speed *= Math.pow(.002, seconds) // the finger places it; only the speed it lets go with fades
  else {
    for (let i = 0; i < 4; i++) {
      p.speed += ((to - p.at) * 380 - p.speed * 35) * seconds / 4
      p.at += p.speed * seconds / 4
    }
    p.over *= Math.pow(.00001, seconds)
  }
  const clear = hold.held || Math.abs(to - p.at) > .06
  p.glass += ((clear ? 1 : 0) - p.glass) * (1 - Math.exp(-seconds * (clear ? 17 : 10)))
  const landed = !hold.held && Math.abs(to - p.at) < .002 && Math.abs(p.speed) < .03 && Math.abs(p.over) < .05 && p.glass < .006
  if (landed) Object.assign(p, restingAt(to))
  return landed
}

interface Parts {
  track: HTMLElement
  /** The plain pill, and the picked-colour words inside it that stay still as it moves. */
  pill: HTMLElement
  ink: HTMLElement
  canvas: HTMLCanvasElement
}

/** The glass, drawn over the track. Null where the browser has no canvas to give: the plain pill then slides by itself. */
function glassOn({ track, canvas }: Parts, words: readonly string[]): ((p: Pill, x: number, clear: number) => void) | null {
  const width = words.length * WORD + 2 * INSET, W = width + 2 * ROOM, H = TRACK + 2 * ROOM, cy = H / 2
  const sheet = (el: HTMLCanvasElement) => {
    el.width = W * SHARP; el.height = H * SHARP
    const on = el.getContext('2d')
    on?.setTransform(SHARP, 0, 0, SHARP, 0, 0)
    return on
  }
  const under = document.createElement('canvas'), text = document.createElement('canvas')
  const c = sheet(canvas), u = sheet(under), t = sheet(text)
  if (!c || !u || !t) return null
  canvas.style.width = `${W}px`; canvas.style.height = `${H}px`

  const css = getComputedStyle(track), token = (name: string) => css.getPropertyValue(name).trim()
  const color = {
    menu: token('--popover'), track: token('--app-mode-track'), pill: token('--app-mode-pill'), word: token('--muted-foreground'), ink: token('--foreground'),
    shadow: token('--app-glass-shadow'), veil: token('--app-glass-veil'), shine: token('--app-glass-shine'), none: token('--app-glass-none'), foot: token('--app-glass-foot'),
    edge: token('--app-glass-edge'), rim: token('--app-glass-rim'), edgeFoot: token('--app-glass-edge-foot'),
  }
  const size = parseFloat(css.fontSize)
  u.fillStyle = color.menu; u.fillRect(0, 0, W, H)
  u.fillStyle = color.track; u.beginPath(); u.roundRect(ROOM, ROOM, width, TRACK, TRACK / 2); u.fill()
  t.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`; t.textAlign = 'center'

  return (p, left, clear) => {
    c.clearRect(0, 0, W, H)
    const x = left + ROOM, rush = Math.min(1, Math.abs(p.speed) / 12)
    const hw = WORD / 2 + 4 * clear + 4 * rush, hh = TRACK / 2 - INSET + 5 * clear - 1.2 * rush, zoom = 1 + .1 * clear
    const shape = (by: number) => { const s = new Path2D(); s.roundRect(x - hw + by, cy - hh + by, 2 * (hw - by), 2 * (hh - by), hh - by); return s }
    const fill = (by: string | CanvasGradient, alpha = 1) => { c.globalAlpha = alpha; c.fillStyle = by; c.fillRect(x - hw, cy - hh, 2 * hw, 2 * hh); c.globalAlpha = 1 }

    t.clearRect(0, 0, W, H)
    words.forEach((word, i) => {
      const picked = ease(1.3 - Math.abs(i - p.at) * 1.5)
      for (const [by, alpha] of [[color.word, 1 - picked], [color.ink, picked]] as const) {
        t.globalAlpha = alpha; t.fillStyle = by; t.fillText(word, middle(i) + ROOM, cy + size * .356)
      }
    })

    c.save(); c.shadowColor = color.shadow; c.shadowBlur = 9 * SHARP; c.shadowOffsetY = 2.5 * SHARP; c.fillStyle = color.track; c.fill(shape(0)); c.restore()
    c.save(); c.clip(shape(0))
    // Column by column: a little bigger in the middle, and pulled in from well outside at the two ends, as a lens does.
    const bend = (from: HTMLCanvasElement, overlap: number) => {
      for (let d = -hw; d < hw; d += 1 / SHARP) {
        const e = Math.abs(d / hw), end = e ** 6, tall = H * (1 + (zoom - 1) * (1 - end))
        const source = x + Math.sign(d) * hw * (e / zoom + (1.1 - 1 / zoom) * end)
        c.drawImage(from, clamp(source * SHARP, 0, W * SHARP - 1), 0, 1, H * SHARP, x + d, cy - tall / 2, overlap / SHARP, tall)
      }
    }
    bend(under, 1.35)
    // The pill's own colour stays until it has cleared.
    fill(color.pill, (1 - clear) * .9); fill(color.veil)
    const light = c.createLinearGradient(0, cy - hh, 0, cy + hh)
    light.addColorStop(0, color.shine); light.addColorStop(.4, color.none); light.addColorStop(1, color.foot)
    fill(light)
    bend(text, 1)
    c.restore()
    const rim = c.createLinearGradient(x - hw * .5, cy - hh, x + hw * .5, cy + hh)
    rim.addColorStop(0, color.edge); rim.addColorStop(.4, color.rim); rim.addColorStop(.62, color.rim); rim.addColorStop(1, color.edgeFoot)
    c.strokeStyle = rim; c.lineWidth = .9; c.stroke(shape(.45))
  }
}

export interface ModePill {
  /** Word `i` is picked: the pill goes there. */
  go: (i: number) => void
  stop: () => void
}

/** Runs the pill over `words`, from the one at `start`. `onPick` hears each word as the pill is dragged over it, or the one clicked. */
export function modePill(parts: Parts, words: readonly string[], start: number, onPick: (i: number) => void): ModePill {
  const { track, pill, ink, canvas } = parts
  const less = window.matchMedia('(prefers-reduced-motion: reduce)')
  const p = restingAt(start)
  let to = start, frame = 0, last = 0
  let drag: { id: number; x: number; from: number; at: number; onPill: boolean; moved: boolean } | null = null
  // Made as the pill first moves, so opening the menu draws nothing. Made again each time it sets off: the theme may have changed.
  let glass: ReturnType<typeof glassOn> = null

  const show = () => {
    const x = middle(clamp(p.at, 0, words.length - 1)) + p.over, shift = x - middle(0), clear = ease(p.glass)
    pill.style.transform = `translateX(${shift.toFixed(2)}px)`
    ink.style.transform = `translateX(${(-shift).toFixed(2)}px)`
    const draw = clear >= .005 ? glass : null
    pill.style.opacity = draw ? String(1 - clear) : '1'
    // Gone at rest, not only clear: it's wider than the menu, which would count it as its own width.
    canvas.hidden = draw === null
    canvas.style.opacity = draw ? String(Math.min(1, clear * 1.6)) : '0'
    draw?.(p, x, clear)
  }
  const place = () => { cancelAnimationFrame(frame); frame = 0; Object.assign(p, restingAt(to)); show() }
  const tick = (now: number) => {
    if (less.matches) { place(); return }
    const seconds = clamp((now - last) / 1000, .001, .033)
    last = now
    const landed = step(p, seconds, to, { held: drag?.onPill === true, dragged: drag?.moved === true })
    show()
    frame = landed ? 0 : requestAnimationFrame(tick)
  }
  const wake = () => {
    if (less.matches) { place(); return }
    if (frame) return
    glass = glassOn(parts, words)
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }

  /** Where a press is along the track, in its own pixels: the menu is a little smaller while it opens. */
  const along = (e: PointerEvent) => { const r = track.getBoundingClientRect(); return (e.clientX - r.left) * (words.length * WORD + 2 * INSET) / r.width }
  const nearest = (at: number) => clamp(Math.round(at), 0, words.length - 1)
  const pick = (i: number) => { if (i !== to) { to = i; onPick(i) } }

  const down = (e: PointerEvent) => {
    if (e.button !== 0 || drag) return
    track.setPointerCapture(e.pointerId)
    const x = along(e)
    drag = { id: e.pointerId, x, from: p.at, at: performance.now(), onPill: Math.abs(x - middle(p.at)) < WORD / 2, moved: false }
    if (drag.onPill) wake()
  }
  const move = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId || !drag.onPill) return
    const x = along(e)
    if (!drag.moved) {
      if (Math.abs(x - drag.x) < SLOP) return
      drag.moved = true; drag.x = x; track.dataset.dragging = ''
    }
    const pulled = drag.from + (x - drag.x) / WORD, at = clamp(pulled, 0, words.length - 1), past = (pulled - at) * WORD
    const now = performance.now(), ms = Math.max(8, now - drag.at)
    drag.at = now
    p.speed = p.speed * .5 + clamp((at - p.at) / ms * 1000, -12, 12) * .5
    p.at = at
    p.over = Math.sign(past) * 7 * (1 - Math.exp(-Math.abs(past) / 60))
    pick(nearest(at))
    wake()
  }
  const letGo = () => { drag = null; delete track.dataset.dragging }
  const release = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return
    const { moved } = drag
    letGo()
    // A press the browser took back (a system gesture) picks nothing more.
    if (e.type !== 'pointercancel') pick(moved ? nearest(p.at + p.speed * .05) : nearest((along(e) - middle(0)) / WORD))
    wake()
  }
  track.addEventListener('pointerdown', down)
  track.addEventListener('pointermove', move)
  track.addEventListener('pointerup', release)
  track.addEventListener('pointercancel', release)
  show()

  return {
    // A drag's own picks come back here already known. Any other pick (a key, while the pill is held) ends the drag, so the
    // pill never rests on a word that isn't the picked one.
    go: i => { if (i === to) return; letGo(); to = i; wake() },
    stop: () => {
      letGo()
      cancelAnimationFrame(frame)
      track.removeEventListener('pointerdown', down)
      track.removeEventListener('pointermove', move)
      track.removeEventListener('pointerup', release)
      track.removeEventListener('pointercancel', release)
    },
  }
}
