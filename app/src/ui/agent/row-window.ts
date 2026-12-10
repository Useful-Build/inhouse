// A long thread keeps its far rows as stubs (thread.tsx `ThreadStub`): a row far above or below the view is drawn as an
// empty box of the height it had, so a 500-message chat costs about as much to draw, scroll and stream into as a short one.
// The thread's height and the reader's place don't change: a stub is exactly as tall as its row was, and when a row comes
// back (or has a different height than it had, after the thread was resized) the view is put back on the row it was on.
// Browser find sees only the rows that are drawn. A row the text selection touches, or the focus is in, stays drawn. It is its own file so thread.tsx exports only components (fast refresh).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/** Rows (a question, a note or an answer turn each) a thread holds before its far rows become stubs. */
export const WINDOW_FROM = 100
/** The newest rows are never stubs: the turn being written, the pinned question and the end of the thread. */
const KEEP_LAST = 8
/** A stub comes back this far (in views) before it reaches the view, and a row goes only when it is farther than `GO_FAR`: the gap keeps a row at the edge from flapping. */
const COME_BACK = '300%'
const GO_FAR = '600%'
const NONE: ReadonlySet<string> = new Set()

interface Place { el: HTMLElement; offset: number }

/** The first row that reaches into the view, and how far its top is below the view's top. */
function firstRowInView(view: HTMLElement, rows: Iterable<HTMLElement>): Place | null {
  const top = view.getBoundingClientRect().top
  for (const el of rows) {
    const r = el.getBoundingClientRect()
    if (r.bottom > top + 0.5) return { el, offset: r.top - top }
  }
  return null
}

/**
 * Which rows of the thread in `viewport` are stubs, once it holds more than `WINDOW_FROM` of them (`count`). `heightOf` is the
 * height a stub keeps. `key` is the thread: each chat starts with none.
 */
export function useRowWindow(viewport: RefObject<HTMLDivElement | null>, count: number, key: string): { far: ReadonlySet<string>; heightOf(id: string): number | undefined; quiet(index: number): 'off' | undefined } {
  const [shown, setShown] = useState<{ key: string; far: ReadonlySet<string> }>({ key, far: NONE })
  const far = shown.key === key ? shown.far : NONE
  const heights = useRef(new Map<string, number>())
  const place = useRef<Place | null>(null)
  const windowed = count > WINDOW_FROM

  // The view goes back to the row it was on, after rows came back or went (a row that returns can be another height).
  useLayoutEffect(() => {
    const was = place.current
    const view = viewport.current
    place.current = null
    if (!was || !view || !was.el.isConnected) return
    const moved = was.el.getBoundingClientRect().top - view.getBoundingClientRect().top - was.offset
    if (Math.abs(moved) > 0.5) view.scrollBy({ top: moved, behavior: 'instant' })
  }, [far, viewport])

  useEffect(() => {
    const view = viewport.current
    const log = view?.querySelector<HTMLElement>('[role="log"]')
    if (!windowed || !view || !log || typeof IntersectionObserver === 'undefined') return
    const kept = heights.current
    const rows = new Map<string, HTMLElement>()
    let stubs = new Set<string>()
    const inOrder = () => [...log.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.messageId !== undefined)
    const change = (back: string[], gone: [string, number][]) => {
      if (back.length === 0 && gone.length === 0) return
      place.current ??= firstRowInView(view, inOrder())
      stubs = new Set(stubs)
      for (const id of back) stubs.delete(id)
      for (const [id, h] of gone) { stubs.add(id); kept.set(id, h) }
      setShown({ key, far: stubs })
    }
    const comeBack = new IntersectionObserver(entries => {
      change(entries.flatMap(e => (e.isIntersecting && e.target instanceof HTMLElement && stubs.has(e.target.dataset.messageId ?? '') ? [e.target.dataset.messageId!] : [])), [])
    }, { root: view, rootMargin: `${COME_BACK} 0px` })
    const goFar = new IntersectionObserver(entries => {
      const newest = new Set(inOrder().slice(-KEEP_LAST).map(el => el.dataset.messageId))
      const gone: [string, number][] = []
      for (const e of entries) {
        const el = e.target
        const id = el instanceof HTMLElement ? el.dataset.messageId : undefined
        // A row with the focus stays, so the reader's place in the keyboard order isn't lost; so does a row the text selection
        // touches, or a long selection would lose its start and Copy would take less than was selected.
        if (e.isIntersecting || id === undefined || stubs.has(id) || newest.has(id) || el.contains(document.activeElement) || window.getSelection()?.containsNode(el, true)) continue
        gone.push([id, e.boundingClientRect.height])
      }
      change([], gone)
    }, { root: view, rootMargin: `${GO_FAR} 0px` })
    const watch = (el: HTMLElement) => {
      const id = el.dataset.messageId
      if (id === undefined || rows.get(id) === el) return
      rows.set(id, el)
      comeBack.observe(el)
      goFar.observe(el)
    }
    const drop = (el: HTMLElement) => {
      const id = el.dataset.messageId
      if (id === undefined || rows.get(id) !== el) return
      rows.delete(id)
      comeBack.unobserve(el)
      goFar.unobserve(el)
    }
    inOrder().forEach(watch)
    const changes = new MutationObserver(records => {
      for (const r of records) {
        r.removedNodes.forEach(n => { if (n instanceof HTMLElement) drop(n) })
        r.addedNodes.forEach(n => { if (n instanceof HTMLElement) watch(n) })
      }
    })
    changes.observe(log, { childList: true })
    return () => {
      changes.disconnect()
      comeBack.disconnect()
      goFar.disconnect()
      kept.clear()
      setShown({ key, far: NONE })
    }
  }, [windowed, key, viewport])

  // A row that comes back is a new element in the log, and a log reads out what is added to it: every row of a long thread
  // but the newest ones is drawn quiet (the stub's too, ThreadStub), so a row that returns is never read out. A row's
  // attribute can't be set when it goes: the stub and the row are different components, so the row that returns is new.
  return { far, heightOf: id => heights.current.get(id), quiet: index => (windowed && index < count - KEEP_LAST ? 'off' : undefined) }
}
