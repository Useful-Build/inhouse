import { useEffect } from 'react'
import { useChunk } from '../lib/lazy-route'
import { handoffChunk } from './handoff-chunk'

/**
 * The product build while its client has no data yet (the first read, `meta`, is loading): one neutral loading screen in
 * place of the pages (App.tsx, start-screen.ts). A browser that was signed in shows the shell's frame instead
 * (start-screen.ts `wasSignedIn`), so this is a first visit's, or one after signing out. The demo never shows it: its
 * Loading scenario keeps its own skeletons. `onDrawn` (a stable function) hears that the logo has finished drawing itself.
 */
export function NotConnected({ onDrawn }: { onDrawn: () => void }) {
  useEffect(() => { document.title = 'Inhouse' }, [])
  const DrawnMark = useChunk(handoffChunk)?.DrawnMark
  return (
    <main id="main" data-app-loading tabIndex={-1} className="box-border flex min-h-dvh items-center justify-center overflow-hidden bg-background p-6 outline-none">
      <h1 className="sr-only">Loading Inhouse</h1>
      {/* The logo is in the window's exact middle, where its way to the sidebar starts, so the status hangs under it, clear of the foot rising into place. */}
      <div className="relative size-22">
        {DrawnMark && <DrawnMark onDrawn={onDrawn} />}
        <p role="status" className="absolute top-full left-1/2 mt-5 -translate-x-1/2 text-sm text-foreground-3">Loading…</p>
      </div>
    </main>
  )
}
