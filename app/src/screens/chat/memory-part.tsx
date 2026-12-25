// The chat's `memory` part, as the page loads it. The card (MemoryCard.tsx, with the approval card's answers) loads on first
// use or with the idle prefetch below, outside Today's first load (build-support/entry-graph.test.ts), as question-part.tsx.
import { Suspense, lazy, useState } from 'react'
import { chunk } from '../../lib/lazy-route'
import type { ProposedRule } from '../../agent/types'
import { ACTION_CARD } from './ask-look'

const card = chunk(() => import('./MemoryCard'))
const Lazy = lazy(async () => {
  const m = await card.load()
  return m === undefined ? new Promise<never>(() => {}) : { default: m.MemoryCard }
})
// A failed prefetch is let go here: the load where the card is wanted tries again (and fails loud).
const prefetch = () => { card.load().catch(() => {}) }
if (typeof window !== 'undefined') {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 4000 })
  else setTimeout(prefetch, 2000)
}

export function MemoryPart({ rule }: { rule: ProposedRule }) {
  const [Ready] = useState(() => card.get()?.MemoryCard)
  if (Ready) return <Ready rule={rule} />
  return (
    <Suspense fallback={<div role="status" className={ACTION_CARD}><p className="m-0 text-base whitespace-pre-wrap wrap-anywhere">{rule.text}</p></div>}>
      <Lazy rule={rule} />
    </Suspense>
  )
}
