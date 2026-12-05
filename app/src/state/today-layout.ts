// Today's last settled layout (Today redesign, build 1), kept in this browser: while Today's lists are read on the next
// visit, the page draws in that layout, so a brand with cards doesn't open centred and then jump to the docked composer.
// A first visit, or storage that can't be read, starts centred (day one's layout) and the console says why.

export type TodayLayout = 'docked' | 'centred'

const KEY = 'inhouse.ui.todayLayout.v1'

/** The layout Today settled in last time, or null when it never has here (or storage can't be read). */
export function lastTodayLayout(): TodayLayout | null {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'docked' || v === 'centred' ? v : null
  } catch (e) {
    console.warn('Inhouse: could not read the last Today layout.', e)
    return null
  }
}

/** Keeps the layout Today settled in. Storage that refuses the write leaves the next visit to start centred, and says why. */
export function saveTodayLayout(layout: TodayLayout): void {
  try { localStorage.setItem(KEY, layout) }
  catch (e) { console.warn('Inhouse: could not save the Today layout.', e) }
}
