// Back from an external sign-in page can restore this document from the browser's back-forward cache with old local state
// (disabled buttons, "Opening the sign-in"). Run `reset` when a persisted `pageshow` restores it.
import { useEffect, useEffectEvent } from 'react'

export function useResetOnRestore(reset: () => void): void {
  const onReset = useEffectEvent(reset)
  useEffect(() => {
    const on = (e: PageTransitionEvent) => { if (e.persisted) onReset() }
    window.addEventListener('pageshow', on)
    return () => window.removeEventListener('pageshow', on)
  }, [])
}
