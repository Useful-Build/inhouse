// Today's lists couldn't be read: one centred card with Try again (the list's own retry). A list that failed is never a
// quiet day or day one.
import { useState } from 'react'
import type { AgentErrorCode } from '../../../agent/types'
import { Icon } from '../../../ui'
import { canRetry } from '../../../ui/retry-rule'
import { Lead, SceneButton, Slab } from './parts'

/** Why, when the error says; else what the board says (the reads are kept: nothing is lost by trying again). */
const WHY: Partial<Record<AgentErrorCode, string>> = {
  forbidden: "You don't have access to this.",
  unauthorized: 'Sign in again to see this.',
  rate_limited: 'Too many tries. Wait a moment and try again.',
}

export function LoadFailed({ what, error, onRetry }: { what: string; error?: AgentErrorCode; onRetry: () => void }) {
  const [retrying, setRetrying] = useState(false)
  return (
    <Slab data-scene-card="error" role="alert" className="mx-auto max-w-130 px-7 pt-7 pb-6 text-center">
      <span aria-hidden="true" className="mx-auto grid size-12 place-items-center rounded-full bg-fill text-foreground-3"><Icon name="cloud_off" size={22} weight={400} /></span>
      <h2 className="m-0 mt-4 text-scene-alert font-semibold tracking-stat">Couldn't load {what}</h2>
      <Lead className="mt-1.5">{(error && WHY[error]) ?? "Your connection dropped while reading them. Nothing is lost: the check's results are saved."}</Lead>
      {canRetry(error) && (
        <SceneButton tone="primary" busy={retrying} className="mt-4.5 px-4.5" onClick={() => { setRetrying(true); onRetry() }}>
          {retrying ? 'Trying again' : 'Try again'}
        </SceneButton>
      )}
    </Slab>
  )
}
