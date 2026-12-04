// A skill page's read of its instructions, with the failure kept for the skill that failed (U-07 follow-up): going from a
// skill whose read failed to another one must not show the other one "Couldn't load the instructions".
import { useEffect, useState } from 'react'
import { AgentError } from '../agent'
import type { AgentErrorCode } from '../agent'

/**
 * Asks `load` for the skill named `want` (null: nothing to read) whenever the name changes, or after `retry`. `failed` is
 * the code of a read of THIS skill that failed, and null for any other: the failure belongs to the name that failed.
 */
export function useSkillRead(want: string | null, load: (name: string) => Promise<void>): { failed: AgentErrorCode | null; retry: () => void } {
  const [failure, setFailure] = useState<{ name: string; code: AgentErrorCode } | null>(null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!want) return
    let current = true
    // A read starts: an earlier failure of this name (we came back to it) is not what the page shows while it waits.
    setFailure(f => (f?.name === want ? null : f))
    load(want).catch((err: unknown) => {
      console.warn(`Inhouse: could not load the instructions for ${want}.`, err)
      if (current) setFailure({ name: want, code: err instanceof AgentError ? err.code : 'unknown' })
    })
    return () => { current = false }
    // `load` is the agent's, the same for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, tries])
  return { failed: want !== null && failure?.name === want ? failure.code : null, retry: () => { setFailure(null); setTries(t => t + 1) } }
}
