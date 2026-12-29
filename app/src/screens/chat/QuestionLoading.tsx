// "Loading the question.", for a card that is slow to come. Most are there in a moment, so the line waits before it shows
// and a new question never flashes it. `now`: at once, after the person asked for the read (Try again).
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { CONFIRMATION_SHEET } from '../../ui/agent/confirmation-sheet'

/** How long a question may take before the page says it is loading. */
export const SLOW_MS = 1000

export function QuestionLoading({ now = false }: { now?: boolean }) {
  const [slow, setSlow] = useState(now)
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(id)
  }, [])
  return <div data-question="loading" hidden={!slow} role="status" className={cn(CONFIRMATION_SHEET, 'w-prose-measure text-sm text-muted-foreground')}>Loading the question.</div>
}
