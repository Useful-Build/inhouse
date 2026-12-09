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

/** The collapsed sidebar, the icon rail: index.css's `--app-sidebar-rail`. */
export const SIDEBAR_RAIL = 62

/**
 * The chat's side panel. Its widest is also held back by the room the chat needs (CHAT_MIN_WIDTH): the split's group keeps
 * the page's column at least that wide. 640px gives a saved page room for its own layout at the first open.
 */
export const SIDE_PANEL_WIDTH: PaneWidth = { key: 'inhouse.ui.sidePanelWidth.v1', initial: 640, min: 360, max: 1600 }

/** The least the chat keeps beside the side panel: its composer and a short answer still read. */
export const CHAT_MIN_WIDTH = 380

/**
 * Whether a window this wide holds the sidebar (or its rail), the chat and the side panel at their least. Narrower (a
 * small laptop window, phones are below 761px) the panel shows at full screen instead (shell/panel-full.ts).
 */
export const splitFits = (width: number, rail: boolean): boolean =>
  width >= (rail ? SIDEBAR_RAIL : SIDEBAR_WIDTH.min) + CHAT_MIN_WIDTH + SIDE_PANEL_WIDTH.min

/**
 * The widths beside an open side panel in a split `width` px wide (`splitFits` holds), from the widths the person kept: the
 * panel narrows first so the chat keeps CHAT_MIN_WIDTH, never under its own least; only then the sidebar, never under its
 * own least (`splitFits` guarantees the room). Left to itself the split takes missing room from the sidebar first and drops
 * it to its rail behind the store's back, so the full sidebar was drawn clipped inside a 62px strip.
 */
export function splitWidths(width: number, kept: { sidebar: number; panel: number }): { sidebar: number; chat: number; panel: number } {
  const panel = clampWidth(kept.panel, SIDE_PANEL_WIDTH.min, width - kept.sidebar - CHAT_MIN_WIDTH)
  const sidebar = clampWidth(kept.sidebar, SIDEBAR_WIDTH.min, width - CHAT_MIN_WIDTH - panel)
  return { sidebar, chat: width - sidebar - panel, panel }
}

/**
 * The widths to give the split after a change the person didn't make (the side panel opening, the window resizing, a
 * kept layout coming back), or null to leave it as it is. Left: no open panel (`panel` null), the sidebar at its rail (the
 * store's choice), a panel at full screen (`forced`), and a window too narrow for the split (`splitFits`), where the
 * chat's least can't be kept. Else `splitWidths` from the kept widths, so a panel narrowed for a small window widens back
 * as the window does; null when the split already shows them (`now`, in px, within a pixel of rounding).
 */
export function fitWidths(
  now: { width: number; sidebar: number; panel: number | null; rail: boolean; forced: boolean },
  kept: { sidebar: number; panel: number },
): { sidebar: number; chat: number; panel: number } | null {
  if (now.panel === null || now.rail || now.forced || !splitFits(now.width, false)) return null
  const w = splitWidths(now.width, kept)
  return Math.abs(w.sidebar - now.sidebar) < 2 && Math.abs(w.panel - now.panel) < 2 ? null : w
}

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
