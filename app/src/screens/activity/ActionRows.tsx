// Activity's actions: what the Inhouse agent changed or proposed, with where each got to, and "Stop allowing this" on an
// action that ran under a permission this person may remove. Read when the page opens; the page lists them in its days
// beside the day's lines, newest first. Nothing shows until read (the demo's are its sample cards, mock-actions.ts).
//
// The card names the permission it ran under (`permissionId`); the question names that permission, so it is
// clear what stops.
import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../../agent'
import type { ActionCard, Permission } from '../../agent/types'
import { useCtx, useUi } from '../../state/store'
import { useLiveRead } from '../../state/store-hooks'
import { fmtTime } from '../../lib/format'
import { display } from '../../state/display'
import { Button, Icon } from '../../ui'
import { Confirm } from '../../ui/fields'
import { removeRefusal, REMOVED_WORDS, askAgainWords } from '../settings/permission-words'
import { LoadError } from '../../ui/retry'
import { AgentError } from '../../agent/types'
import { useBrandPerson } from '../../shell/asks-count'
import { actionLine, actionTitle, activityActions, stopAllowing } from './action-rows'
import { whoseCard } from '../chat/ask-card'
import type { Whose } from '../chat/ask-card'

export interface ActivityActions {
  /** The rows the search leaves, newest first; null while they are read. */
  rows: ActionCard[] | null
  /** One row, drawn as a day's line is. */
  row: (card: ActionCard) => ReactNode
  /** A refused removal, and the "Ask first from now on?" question while it is asked. */
  around: ReactNode
  /** The actions couldn't be read, so an empty page isn't "nothing happened". */
  failed: boolean
  /** "Couldn't load" with Retry, for the page, when a read failed before it showed anything. */
  problem: ReactNode
}

/** `needle`: the page's search, lower case. */
export function useActivityActions(needle: string): ActivityActions {
  const showToast = useUi(s => s.showToast)
  const [actions, setActions] = useState<ActionCard[] | null>(null)
  const [permissions, setPermissions] = useState<Permission[] | null>(null)
  const [actionsError, setActionsError] = useState<unknown>(null)
  const [permissionsError, setPermissionsError] = useState<unknown>(null)
  const { data } = useCtx()
  // Only a brand person has actions and permissions (routes 110 and 120): nothing is read until `me()` is in.
  const brandPerson = useBrandPerson()
  const [asking, setAsking] = useState<{ permission: Permission; whose: Whose } | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const meId = agent.me()?.memberId
  const whose = (a: ActionCard) => whoseCard(a, meId, id => data.people.members.find(m => m.id === id)?.name)
  // A read behind rows already shown that fails leaves them as they are; one that never showed anything says so.
  const readPermissions = useCallback(() => agent.permissions().then(setPermissions, (e: unknown) => { console.warn('Inhouse: could not read the permissions for Activity.', e); setPermissionsError(e) }), [])
  const read = useCallback(() => Promise.all([
    agent.actions().then(a => setActions(activityActions(a)), (e: unknown) => { console.warn("Inhouse: could not read the agent's actions for Activity.", e); setActionsError(e) }),
    readPermissions(),
  ]), [readPermissions])
  // Read again when an action moves on or a permission changes anywhere (the agent's work, an answer in another tab).
  const retry = useLiveRead(['activity', 'approvals', 'permissions'], read, { on: brandPerson })

  // Without the permissions the rows still read, but none can offer "Stop allowing this", so that is said too.
  const failed = actions === null && actionsError !== null
  const loadError = failed ? actionsError : permissions === null ? permissionsError : null
  const rows = !brandPerson || failed ? [] : actions === null ? null : actions.filter(a => !needle || actionLine(a, whose(a)).toLowerCase().includes(needle))
  const stop = (p: Permission) => {
    setRefusal(null)
    agent.removePermission(p.id, p.rev).then(items => {
      setPermissions(items)
      showToast(REMOVED_WORDS, { icon: 'check' })
    }, (e: unknown) => { setRefusal(removeRefusal(e)); void readPermissions() })
  }
  const row = (a: ActionCard) => {
    const offer = stopAllowing(a, permissions ?? [])
    return (
      <li key={a.id} data-activity-action={a.state} data-reveal tabIndex={-1} className="flex min-h-13 flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-lg py-2 pr-3 pl-3">
        <Icon name="bolt" size={19} className="flex-none text-muted-foreground" />
        <span className="min-w-0 flex-1 basis-48 text-md text-pretty wrap-anywhere">{actionLine(a, whose(a))}</span>
        <span data-activity-time className="flex-none text-sm whitespace-nowrap text-muted-foreground tabular-nums">{fmtTime(a.askedAt, display())}</span>
        {offer && <Button variant="soft" size="sm" aria-label={`Stop allowing this: ${actionTitle(a)}`} onClick={() => setAsking({ permission: offer, whose: whose(a) })}>Stop allowing this</Button>}
      </li>
    )
  }
  const around = (
    <>
      {refusal && <p role="alert" className="m-0 mt-6 text-sm text-destructive-text">{refusal}</p>}
      {asking && (
        <Confirm label="Ask first from now on?" title="Ask first from now on?" action="Ask first" tone="primary" onCancel={() => setAsking(null)} onConfirm={() => { const p = asking.permission; setAsking(null); stop(p) }}>
          {askAgainWords(asking.permission.title, asking.whose)}
        </Confirm>
      )}
    </>
  )
  const problem = loadError !== null && <LoadError what={failed ? "the agent's actions" : 'the auto-approvals'} error={loadError instanceof AgentError ? loadError.code : undefined} onRetry={retry} />
  return { rows, row, around, failed, problem }
}
