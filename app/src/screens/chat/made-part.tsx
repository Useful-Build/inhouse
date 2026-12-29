// A card an answer carries (MadeCards.tsx), as the page loads it: the card's code loads on first use, at idle (App.tsx), or
// before a stored chat's page that has one (card-code.ts), outside Today's first load. Until it is in, nothing shows.
import { Suspense, lazy, useState } from 'react'
import { useChunk } from '../../lib/lazy-route'
import type { AgentData, MessagePart } from '../../agent/types'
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

const MADE: ReadonlySet<MessagePart['type']> = new Set<MadePart['type']>(['approval', 'table', 'skill', 'routine'])

/**
 * Whether a sample task (the demo's: its turns are here with no read) has to wait for its cards' code. A stored one's read
 * waits for it already (store-history.ts). Drawn without it, a card would land later and push the thread under the reader.
 */
export function useSampleWaits(turns: AgentData['chat']['chats'][number]['turns'] | undefined): boolean {
  const has = turns?.some(t => t.role === 'agent' && t.parts.some(p => MADE.has(p.type))) === true
  const code = useChunk(madeCode, has)
  return has && (code ?? madeCode.get()) === undefined
}
