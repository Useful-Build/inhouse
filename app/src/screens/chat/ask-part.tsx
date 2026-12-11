// The chat's `ask` part, as the page loads it. The action card (AskCard.tsx, its rows and words) loads on first use or with
// the idle prefetch below, outside Today's first load (scripts/check-bundle.mjs, build-support/entry-graph.test.ts). Until it
// is in, the part shows the card's own loading look, so nothing changes shape when it lands. Once loaded it renders
// directly, decided once per mount (as lazy-route.tsx). A module Vite's preload-error handling left undefined never settles:
// the stand-in stays until the reload.
import { Suspense, lazy, useState } from 'react'
import { chunk } from '../../lib/lazy-route'
import { cn } from '@/lib/utils'
import { useFoldFocus } from './card-fold'
import { ACTION_CARD, ACTION_CARD_LOADING } from './ask-look'

const card = chunk(() => import('./AskCard'))
const Lazy = lazy(async () => {
  const m = await card.load()
  return m === undefined ? new Promise<never>(() => {}) : { default: m.AskPart }
})
// A failed prefetch is let go here: the load where the card is wanted tries again (and fails loud).
const prefetch = () => { card.load().catch(() => {}) }
if (typeof window !== 'undefined') {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 4000 })
  else setTimeout(prefetch, 2000)
}

export function AskPart({ actionId }: { actionId: string }) {
  const [Ready] = useState(() => card.get()?.AskPart)
  // The card's place: a card that folds while it holds the focus hands it to the composer (card-fold.ts).
  const place = useFoldFocus({ type: 'ask', actionId })
  return (
    <div ref={place} className="contents">
      {Ready ? <Ready actionId={actionId} /> : (
        <Suspense fallback={<div className={cn(ACTION_CARD, ACTION_CARD_LOADING)} data-action-card="loading" role="status"><span className="min-w-0 flex-1">Loading the action.</span></div>}>
          <Lazy actionId={actionId} />
        </Suspense>
      )}
    </div>
  )
}
