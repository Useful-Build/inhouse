// The layout rules every page state is held to (e2e/layout-sweep.spec.ts). `layoutFaults` reads the page once, in the
// browser, and returns every break of the rules; `recordMoves` keeps what the browser says moved by itself.
import type { Page } from '@playwright/test'

/** One break of a rule: the element (a short selector and its text), what's wrong with it and by how many pixels. */
export interface Fault { rule: 'sideways' | 'cut' | 'shortened' | 'spills' | 'stranded' | 'reach'; element: string; says: string; px: number }
/** Something already drawn that moved by itself: the text that went the farthest, how far, and the browser's layout-shift score. */
export interface Move { what: string; px: number; score: number }

/** Every pop-up the app opens: a dialog, a menu, a select's list. */
export const POPUPS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
const CONTROLS = [
  'button', 'a[href]', 'input', 'select', 'textarea',
  ...['button', 'link', 'switch', 'tab', 'checkbox', 'radio', 'combobox', 'option', 'menuitem', 'menuitemradio', 'menuitemcheckbox'].map(r => `[role="${r}"]`),
].join(', ')

/** Runs in the browser. Self-contained: Playwright sends its source to the page. */
function read({ popups, controls }: { popups: string; controls: string }): Fault[] {
  type Axis = 'x' | 'y'
  type Box = { left: number; top: number; right: number; bottom: number }
  const faults: Fault[] = []
  const styles = new Map<Element, CSSStyleDeclaration>()
  const css = (el: Element) => {
    let s = styles.get(el)
    if (!s) styles.set(el, (s = getComputedStyle(el)))
    return s
  }

  /** `main#main button[role=tab]`: the element after its nearest ancestor with a name of its own. */
  const selector = (el: Element): string => {
    const step = (e: Element) => {
      const role = e.getAttribute('role')
      const mark = [...e.attributes].find(a => a.name.startsWith('data-') && !/^data-(state|slot|side|align|orientation|radix.*|size|variant|spacing)$/.test(a.name))
      return e.localName + (/^[a-z][a-z-]*$/.test(e.id) ? `#${e.id}` : '') + (role ? `[role=${role}]` : '') + (mark ? `[${mark.name}]` : '')
    }
    let named = el.parentElement
    while (named && !/[#[]/.test(step(named))) named = named.parentElement
    return (named ? `${step(named)} ` : '') + step(el)
  }
  const describe = (el: Element) => {
    const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim()
    return `${selector(el)} "${text.length > 60 ? `${text.slice(0, 59)}…` : text}"`
  }
  const add = (rule: Fault['rule'], el: Element, says: string, px: number) => { faults.push({ rule, element: describe(el), says, px: Math.round(px) }) }

  // Hidden from a screen reader means a drawing (a file's thumbnail) or a page behind an open dialog: neither is read or used.
  const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest('[aria-hidden="true"], [inert]')
  const overflow = (el: Element, axis: Axis) => (axis === 'x' ? css(el).overflowX : css(el).overflowY)
  const scrolls = (el: Element, axis: Axis) => /auto|scroll/.test(overflow(el, axis))
  const clips = (el: Element, axis: Axis) => (css(el).display !== 'inline' || el.localName === 'svg') && overflow(el, axis) !== 'visible'
  /** The ancestors that can cut `el`, nearest first: not those an absolute or fixed element is free of. */
  const holders = (el: Element) => {
    const out: Element[] = []
    let position = css(el).position
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = css(p)
      const anchors = s.transform !== 'none' || s.filter !== 'none' || s.contain.includes('paint')
      if (!anchors && (position === 'fixed' || (position === 'absolute' && s.position === 'static'))) continue
      out.push(p)
      position = s.position
    }
    return out
  }
  /** The box an element shows its content in, inside its borders; the window's for null. */
  const inside = (el: Element | null): Box => {
    if (!el) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
    const r = el.getBoundingClientRect()
    const s = css(el)
    return { left: r.left + parseFloat(s.borderLeftWidth), top: r.top + parseFloat(s.borderTopWidth), right: r.right - parseFloat(s.borderRightWidth), bottom: r.bottom - parseFloat(s.borderBottomWidth) }
  }
  /** How far `r` runs past `b`, or below 0 when it's inside. */
  const past = (r: Box, b: Box, axis: Axis) => (axis === 'x' ? Math.max(b.left - r.left, r.right - b.right) : Math.max(b.top - r.top, r.bottom - b.bottom))

  // The page and main never scroll sideways, and nothing that scrolls down also scrolls sideways.
  const page = document.scrollingElement!
  for (const el of new Set([page, document.querySelector('main')!, ...document.querySelectorAll('body *')])) {
    const wide = el.scrollWidth - el.clientWidth
    if (wide <= 1) continue
    const both = scrolls(el, 'x') && scrolls(el, 'y') && el.scrollHeight - el.clientHeight > 1
    if (el === page || el.localName === 'main' || both) add('sideways', el, 'is wider inside than the room it has', wide)
  }

  // Text is never cut without a sign, a shortened one can be read in full somewhere, and none spills out of its card.
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const el = node.parentElement
    if (!el || !node.textContent?.trim() || el.closest('script, style, noscript, title, textarea, option') || !shown(el) || css(el).fontFamily.includes('Symbols')) continue
    range.selectNodeContents(node)
    const lines = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1)
    if (!lines.length) continue
    // A line's box has more room than its letters, above and below: only a cut into the letters counts.
    const slack = { x: 1, y: parseFloat(css(el).fontSize) * 0.25 + 1 }
    const worst = (b: Box, axis: Axis, only: (r: Box) => boolean = () => true) => Math.max(0, ...lines.filter(only).map(r => past(r, b, axis)))
    let block: Element = el
    while (/^(inline|contents)$/.test(css(block).display) && block.parentElement) block = block.parentElement
    const path = [...new Set<Element>([el, ...holders(el)])]

    for (const axis of ['x', 'y'] as const) {
      for (const p of [...path, null]) {
        // What scrolls can be scrolled to, and a fade says there's more.
        if (p && (css(p).maskImage !== 'none' || scrolls(p, axis))) break
        if (p && !clips(p, axis)) continue
        const b = inside(p)
        // A box closed to nothing (a folded row, words for a screen reader only) hides its text on purpose, and so does
        // one that holds a line wholly outside itself: a cut line is one that's partly there.
        if (b.right - b.left <= 4 || b.bottom - b.top <= 4) break
        const by = worst(b, axis, r => past(r, b, 'x') < r.right - r.left - 1 && past(r, b, 'y') < r.bottom - r.top - 1)
        if (by <= slack[axis]) continue
        const dots = axis === 'x' && p === block && (css(block).textOverflow === 'ellipsis' || css(block).webkitLineClamp !== 'none')
        if (!dots) add('cut', el, `is cut ${axis === 'x' ? 'sideways' : 'in height'} by ${p ? selector(p) : 'the window'}, with nothing to say so`, by)
        break
      }
    }

    const short = path.find(p => (css(p).webkitLineClamp !== 'none' && p.scrollHeight - p.clientHeight > 2) || (p === block && css(p).textOverflow === 'ellipsis' && p.scrollWidth - p.clientWidth > 1))
    // Read in full: on hover (a plugin card's one button shows its line), on the page or window it opens, or with the button that unfolds it.
    if (short && !short.closest('[title], [data-slot="tooltip-trigger"], a[href], button, [role="button"], [role="option"]') && !short.closest('[data-card-face]:has([data-slot="tooltip-trigger"]) [data-card-line]') && !(short.id && document.querySelector(`[aria-controls="${CSS.escape(short.id)}"]`))) {
      add('shortened', short, 'is shortened, with nowhere to read the rest', Math.max(short.scrollWidth - short.clientWidth, short.scrollHeight - short.clientHeight))
    }

    const card = path.find(p => p !== el && (css(p).borderLeftWidth !== '0px' || css(p).backgroundColor !== 'rgba(0, 0, 0, 0)' || css(p).boxShadow !== 'none'))
    if (!card) continue
    const between = path.slice(0, path.indexOf(card) + 1)
    for (const axis of ['x', 'y'] as const) {
      const by = worst(inside(card), axis)
      if (by > slack[axis] && !between.some(p => clips(p, axis))) add('spills', el, `runs out of ${selector(card)}`, by)
    }
  }

  // A card's answers never leave the last one alone on a second line: the row is a little too wide for its card. Only
  // answers: filters and chips may wrap wherever they end.
  for (const row of document.querySelectorAll('[data-answers]')) {
    const kids = [...row.children].filter(k => k.getBoundingClientRect().width > 1)
    if (kids.length < 3 || !shown(row)) continue
    const [before, last] = kids.slice(-2).map(k => k.getBoundingClientRect())
    const first = kids[0]!.getBoundingClientRect()
    if (last!.top >= before!.bottom && before!.top < first.bottom) add('stranded', kids.at(-1)!, 'is alone on a second line, its row being too narrow', before!.right + parseFloat(css(row).columnGap) + last!.width - inside(row).right)
  }

  // An open pop-up fits the window, and every control can be brought into view with nothing over its middle.
  for (const el of document.querySelectorAll(popups)) {
    const by = Math.max(past(el.getBoundingClientRect(), inside(null), 'x'), past(el.getBoundingClientRect(), inside(null), 'y'))
    if (shown(el) && by > 1) add('reach', el, 'runs past the edge of the window', by)
  }
  for (const el of document.querySelectorAll(controls)) {
    // A control that takes no click has none to lose.
    if (!shown(el) || css(el).pointerEvents === 'none') continue
    const { width, height } = el.getBoundingClientRect()
    if (width <= 1 || height <= 1) continue
    const path = holders(el)
    const trouble = () => {
      const r = el.getBoundingClientRect()
      let worst = { says: '', px: 2 }
      for (const p of [...path, null]) {
        const by = Math.max(...(['x', 'y'] as const).filter(axis => !p || clips(p, axis)).map(axis => past(r, inside(p), axis)))
        if (by > worst.px) worst = { says: `is cut off by ${p ? selector(p) : 'the window'}`, px: by }
      }
      if (worst.says) return worst
      // A link over two lines has two boxes, and nothing in the middle between them.
      const line = [...el.getClientRects()].find(x => x.width > 0 && x.height > 0)!
      const top = document.elementFromPoint((line.left + line.right) / 2, (line.top + line.bottom) / 2)
      if (!top || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el)) return null
      // A pop-up lies over the page on purpose.
      const popup = top.closest(`${popups}, [role="tooltip"], [data-radix-popper-content-wrapper]`)
      if (popup && !popup.contains(el)) return null
      const over = top.getBoundingClientRect()
      return { says: `is covered by ${describe(top)}`, px: Math.min(r.bottom, over.bottom) - Math.max(r.top, over.top) }
    }
    let bad = trouble()
    if (!bad) continue
    // Out of sight is fine when scrolling brings it back: try that, then put every scroller where it was.
    const scrollers = path.filter(p => (['x', 'y'] as const).some(axis => scrolls(p, axis)))
    const was = scrollers.map(p => ({ left: p.scrollLeft, top: p.scrollTop }))
    for (const p of scrollers) {
      const r = el.getBoundingClientRect()
      const b = inside(p)
      p.scrollBy({ left: (r.left + r.right - b.left - b.right) / 2, top: (r.top + r.bottom - b.top - b.bottom) / 2, behavior: 'instant' })
    }
    if (scrollers.length) bad = trouble()
    scrollers.forEach((p, i) => { p.scrollTo({ ...was[i], behavior: 'instant' }) })
    if (bad) add('reach', el, bad.says, bad.px)
  }
  return faults
}

/** Every break of the rules on the page as it is now. Read it once the layout is still (`layoutStill`). */
export const layoutFaults = (page: Page): Promise<Fault[]> => page.evaluate(read, { popups: POPUPS, controls: CONTROLS })

/**
 * What still has its place from before a window resize (`window` what it is, empty once all is placed). The sidebar's
 * rows take their width from their pane (shell/split.tsx), and a pop-up anchored to a control is placed again to stay in
 * the window (unless the control itself is out of it: the pop-up follows); both come after the resize event, and frames
 * can be still before either.
 */
export const notResized = (page: Page): Promise<string[]> => page.evaluate(popups => {
  const behind: string[] = []
  const sidebar = document.getElementById('sidebar')
  for (const rows of sidebar?.children ?? []) {
    const has = rows.getBoundingClientRect().width, pane = sidebar!.getBoundingClientRect().width
    if (has && Math.abs(has - pane) > 1) behind.push(`sidebar rows ${has}px wide in a ${pane}px pane`)
  }
  for (const wrapper of document.querySelectorAll('[data-radix-popper-content-wrapper]')) {
    const popup = wrapper.querySelector(popups)
    if (!popup) continue
    const control = popup.id ? document.querySelector(`[aria-controls="${popup.id}"]`)?.getBoundingClientRect() : undefined
    if (control && (control.left < 0 || control.top < 0 || control.right > innerWidth || control.bottom > innerHeight)) continue
    const r = popup.getBoundingClientRect()
    const past = Math.max(-r.left, -r.top, r.right - innerWidth, r.bottom - innerHeight)
    if (past > 2) behind.push(`a ${popup.getAttribute('role')} ${Math.round(past)}px past the window`)
  }
  return behind
}, POPUPS)

/** Waits until every element's box and every scroller's place have held for 3 frames (but what turns or pulses for ever). */
export async function layoutStill(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const w = window as unknown as { __still?: { was: string; same: number } }
    const endless = new Set<Element>()
    for (const a of document.getAnimations()) {
      const target = a.effect instanceof KeyframeEffect && a.effect.getComputedTiming().endTime === Infinity ? a.effect.target : null
      if (target) for (const el of [target, ...target.querySelectorAll('*')]) endless.add(el)
    }
    const now = [...document.querySelectorAll('body *')].filter(el => !endless.has(el)).map(el => {
      const r = el.getBoundingClientRect()
      return [r.x, r.y, r.width, r.height, el.scrollTop].join()
    }).join(';')
    const same = w.__still?.was === now ? w.__still.same + 1 : 0
    w.__still = same >= 3 ? undefined : { was: now, same }
    return same >= 3
  })
}

/**
 * Keeps the browser's own layout-shift entries from the page's start, less those a click, a key or a resize caused. Call
 * it before the page opens; what it returns reads them so far.
 */
export async function recordMoves(page: Page): Promise<() => Promise<Move[]>> {
  await page.addInitScript(() => {
    if (window !== window.top) return
    const moves: Move[] = []
    ;(window as unknown as { __moves: Move[] }).__moves = moves
    type Entry = PerformanceEntry & { value: number; hadRecentInput: boolean; sources: { node: Node | null; previousRect: DOMRect; currentRect: DOMRect }[] }
    new PerformanceObserver(list => {
      for (const e of list.getEntries() as Entry[]) {
        if (e.hadRecentInput) continue
        // What was there before and after (a box that came or went didn't move), the farthest first.
        const [most] = e.sources.filter(s => s.previousRect.width > 0 && s.currentRect.width > 0)
          .map(s => ({ px: Math.max(Math.abs(s.currentRect.x - s.previousRect.x), Math.abs(s.currentRect.y - s.previousRect.y)), what: (s.node?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) }))
          .sort((a, b) => b.px - a.px)
        // Under a thousandth of the window is a badge growing by a digit.
        if (e.value >= 0.001) moves.push({ score: e.value, px: most?.px ?? 0, what: most?.what ?? '' })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  })
  return () => page.evaluate(() => (window as unknown as { __moves: Move[] }).__moves)
}
