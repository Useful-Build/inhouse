// The chat's `question` part, as the page loads it. The card (ChatQuestion.tsx, with Approvals' question card) loads on
// first use or with the idle prefetch below, outside Today's first load (scripts/check-bundle.mjs,
// build-support/entry-graph.test.ts), the way the action card does (ask-part.tsx).
import { Suspense, lazy, useState } from 'react'
import { chunk } from '../../lib/lazy-route'
import { cn } from '@/lib/utils'
import { useFoldFocus } from './card-fold'
import { CONFIRMATION_SHEET } from '../../ui/agent'

const card = chunk(() => import('./ChatQuestion'))
const Lazy = lazy(async () => {
  const m = await card.load()
  return m === undefined ? new Promise<never>(() => {}) : { default: m.ChatQuestion }
})
// A failed prefetch is let go here: the load where the card is wanted tries again (and fails loud).
const prefetch = () => { card.load().catch(() => {}) }
if (typeof window !== 'undefined') {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 4000 })
  else setTimeout(prefetch, 2000)
}

export function QuestionPart({ questionId }: { questionId: string }) {
  const [Ready] = useState(() => card.get()?.ChatQuestion)
  // The card's place: a card that folds while it holds the focus hands it to the composer (card-fold.ts).
  const place = useFoldFocus({ type: 'question', questionId })
  return (
    <div ref={place} className="contents">
      {Ready ? <Ready questionId={questionId} /> : (
        <Suspense fallback={<div className={cn(CONFIRMATION_SHEET, 'w-prose-measure text-sm text-muted-foreground')} data-question="loading" role="status">Loading the question.</div>}>
          <Lazy questionId={questionId} />
        </Suspense>
      )}
    </div>
  )
}
