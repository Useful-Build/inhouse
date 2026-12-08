// The widths a person drags the sidebar and the chat's side panel to, kept in this browser so the next visit opens the
// same. A width that was never saved, can't be read or isn't a number starts at the pane's own default; any saved width
// is clamped to the pane's limits on the way in and on the way out, so a stale or hand-edited value can't squeeze the page.

export interface PaneWidth {
  /** The browser storage key. */
  key: string
  /** The width it starts at, in CSS pixels. */
  initial: number
  min: number
  max: number
}

/** The desktop sidebar: 252px as before; narrower than 200 cuts the nav labels, wider than 420 crowds the page. */
export const SIDEBAR_WIDTH: PaneWidth = { key: 'inhouse.ui.sidebarWidth.v1', initial: 252, min: 200, max: 420 }

/**
 * The chat's side panel. Its widest is also held back by the room the chat needs (CHAT_MIN_WIDTH), measured as it shows.
 * 640px gives a saved page room for its own layout at the first open.
 */
export const SIDE_PANEL_WIDTH: PaneWidth = { key: 'inhouse.ui.sidePanelWidth.v1', initial: 640, min: 360, max: 1600 }

/** The least the chat keeps beside the side panel: its composer and a short answer still read. */
export const CHAT_MIN_WIDTH = 380

/** `width` inside `min`..`max`, rounded to a whole pixel. When `max` is under `min` (a window too narrow for both), `min` wins. */
export function clampWidth(width: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, width)))
}

/** The pane's saved width, clamped; its default when none is saved or storage can't be read. */
export function readWidth(pane: PaneWidth): number {
  let raw: string | null
  try { raw = localStorage.getItem(pane.key) }
  catch (e) {
    console.warn('Inhouse: could not read a saved pane width.', e)
    return pane.initial
  }
  const n = raw === null || raw.trim() === '' ? Number.NaN : Number(raw)
  return Number.isFinite(n) ? clampWidth(n, pane.min, pane.max) : pane.initial
}

/** Keeps the pane's width, clamped. Storage that refuses the write leaves the next visit at the default, and says why. */
export function saveWidth(pane: PaneWidth, width: number): void {
  try { localStorage.setItem(pane.key, String(clampWidth(width, pane.min, pane.max))) }
  catch (e) { console.warn('Inhouse: could not save a pane width.', e) }
}

/**
 * Shows the desktop sidebar at `width` (the `--app-sidebar` token on <html>, which its column, the room windows center in
 * and the Skyspace cove read), or at the token's own width with null (the phone drawer). main.tsx applies the saved
 * width before the first render, so the sidebar never eases from the default to it as the page opens.
 */
export function showSidebarWidth(width: number | null): void {
  if (width === null) document.documentElement.style.removeProperty('--app-sidebar')
  else document.documentElement.style.setProperty('--app-sidebar', `${width}px`)
}

/** How far one arrow key press moves a separator, in CSS pixels (Shift moves it further). */
export const KEY_STEP = 16
export const KEY_STEP_BIG = 64

/**
 * The width a key on a separator asks for, or null for a key it doesn't handle. `grows` is the arrow that widens the
 * pane: ArrowRight for a pane left of its separator (the sidebar), ArrowLeft for one right of it (the side panel).
 * Home and End go to the narrowest and the widest.
 */
export function keyWidth(key: string, shift: boolean, width: number, limits: { min: number; max: number; grows: 'ArrowLeft' | 'ArrowRight' }): number | null {
  const step = shift ? KEY_STEP_BIG : KEY_STEP
  const shrinks = limits.grows === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight'
  const next = key === limits.grows ? width + step : key === shrinks ? width - step : key === 'Home' ? limits.min : key === 'End' ? limits.max : null
  return next === null ? null : clampWidth(next, limits.min, limits.max)
}
