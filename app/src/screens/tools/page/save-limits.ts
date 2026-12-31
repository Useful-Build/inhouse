// Saves one action's switch and limits, whichever page holds its row (Shopify's Permissions, Slack's page). The whole row goes
// at the revision it was read at; a stale save shows the row as it is now.
import { CONFLICT, REASON } from '../../../../shared/contract/error-codes'
import { agent } from '../../../agent'
import type { CeilingRow, CeilingValues } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { useUi } from '../../../state/store'
import { changeRefusal } from './ceiling-words'

/** The page's own list: `put` replaces a row in it, `read` reads it again. */
export interface HeldRows { put: (row: CeilingRow) => void; read: () => unknown }

/** What a save sends: the row's switch and limits, and for a level, whether it's always allowed (left out, that stays as it is). */
export type CeilingSave = CeilingValues & { always?: boolean }

/** Resolves with the saved row, or null when it was refused (the reason, after `before`, is told in a toast). */
export async function saveCeiling(row: CeilingRow, next: CeilingSave, { put, read }: HeldRows, before = ''): Promise<CeilingRow | null> {
  try {
    const saved = await agent.setCeiling(row.operation, { ...next, ifRev: row.rev })
    put(saved)
    return saved
  } catch (e) {
    const stale = e instanceof AgentError && e.code === CONFLICT && e.reason !== REASON.notConnected
    // A stale save without the row as it is now: read the list again, so the page never keeps the old values.
    if (stale && e.current) put(e.current as unknown as CeilingRow)
    else if (stale) read()
    useUi.getState().showToast(before + changeRefusal(e), { icon: 'info', tier: 'error' })
    return null
  }
}

/** The same for an edit of its limits, which says so once saved. */
export async function saveLimits(row: CeilingRow, next: CeilingValues, held: HeldRows): Promise<boolean> {
  const saved = await saveCeiling(row, next, held)
  if (saved) useUi.getState().showToast(`Saved the limits for ${row.title}.`, { icon: 'check' })
  return saved !== null
}
