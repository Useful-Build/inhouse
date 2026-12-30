// The app's keyboard shortcuts: ⌘K (or Ctrl+K) opens and closes the command palette, ⌘⇧O starts a new chat and ⌘\ collapses
// the sidebar. They live in the shell, not in the palette, so the palette's chunk (cmdk and its list) can load when it is
// first opened or the browser is idle instead of with Today's first paint (scripts/check-bundle.mjs).
import { useEffect } from 'react'
import { useUi } from '../state/store'
import { mac } from './nav'

/** Whether the event is this letter: by the key, else by its place on the keyboard when the key isn't a Latin letter (a non-Latin layout). */
export const isKey = (e: KeyboardEvent, letter: string) => {
  const k = e.key.toLowerCase()
  return k === letter || (!/^[a-z]$/.test(k) && e.code === `Key${letter.toUpperCase()}`)
}

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘ on a Mac, Ctrl elsewhere, as SHORTCUTS writes them: Ctrl+K stays the Mac's delete-to-end-of-line in a field.
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) return
      const ui = useUi.getState()
      if (isKey(e, 'k') && !e.shiftKey) { e.preventDefault(); if (!e.repeat) ui.patch({ palette: !ui.palette }); return }
      // ⌘⇧O and ⌘\ mean nothing in a field, so they work while typing too (U-11): a chat focuses its composer, and the
      // browser's own binding ran instead.
      if (isKey(e, 'o') && e.shiftKey) { e.preventDefault(); if (!e.repeat) ui.newChat(); return }
      if ((e.code === 'Backslash' || e.key === '\\') && !e.shiftKey && !ui.phone && ui.page !== 'settings') { e.preventDefault(); if (!e.repeat) ui.toggleSidebar() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
