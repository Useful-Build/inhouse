// A card an answer carries (MadeCards.tsx), as the page loads it: the card's code loads on first use, at idle (App.tsx), or
// before a stored chat's page that has one (card-code.ts), outside Today's first load. Until it is in, nothing shows.
import { Suspense, lazy, useState } from 'react'
import { madeCode } from './card-code'
import type { MadePart } from './MadeCards'

const Lazy = lazy(async () => {
  const m = await madeCode.load()
  return m === undefined ? new Promise<never>(() => {}) : { default: m.MadeCard }
})

export function MadeCardPart({ part }: { part: MadePart }) {
  const [Ready] = useState(() => madeCode.get()?.MadeCard)
  return Ready ? <Ready part={part} /> : <Suspense fallback={null}><Lazy part={part} /></Suspense>
}
