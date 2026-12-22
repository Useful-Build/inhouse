// The answers to something that needs a check, where it stands: whether it went out, or for one known to be partly done only
// that a person has seen it ("it didn't go out" would be false, and the server refuses it).
import type { ActionResolution } from '../../agent/types'
import { Button } from '../../ui'

export function ResolveAnswers({ of, seenOnly, disabled, tap, onResolve }: {
  of: string; seenOnly: boolean; disabled: boolean; tap?: string; onResolve: (outcome: ActionResolution) => void
}) {
  const answer = (outcome: ActionResolution, label: string) => (
    <Button variant="outline" size="sm" className={tap} disabled={disabled} aria-label={`${label}: ${of}`} onClick={() => onResolve(outcome)}>{label}</Button>
  )
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {seenOnly ? answer('sent', 'Got it') : <>{answer('sent', 'It went out')}{answer('failed', "It didn't go out")}</>}
    </div>
  )
}
