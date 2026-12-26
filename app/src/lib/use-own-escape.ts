// Escape for a window opened from inside a chat's card (a picture, a chart, a diagram). The app's windows leave Escape to
// the screens (ui/index.tsx `Window`); these are the card's own, so they listen themselves, and first: the sheet, panel or
// file window under one stays open.
import { useEffect } from 'react'

export function useOwnEscape(onClose: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
}
