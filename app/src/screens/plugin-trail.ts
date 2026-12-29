// The way through the plugins' own pages (a connector's, a skill's): a page opened from another one goes back to it, by
// name, and any other goes back to its list. Leaving these pages ends the way. The connect dialog opened from its own
// connector's page isn't leaving: it sits over that page, and closing it is back there.
import { useSyncExternalStore } from 'react'
import { skillBySlug, useCtx, useUi } from '../state/store'
import { skillTitle } from './skill-words'

interface Step { page: 'app' | 'skill'; key: string }
let trail: readonly Step[] = []
const same = (a: Step | undefined, b: Step) => a?.page === b.page && a.key === b.key

// The connector's page the connect dialog sits over (its key), or null when that's the list.
let over: string | null = null
let before = useUi.getState().page

function follow(): void {
  const { page, appKey, skillKey, connectKey } = useUi.getState()
  if (page !== 'connect') over = null
  else if (before === 'app' && appKey === `mcp:${connectKey}`) over = appKey
  before = page
  if (over !== null) return
  if (page !== 'app' && page !== 'skill') { if (trail.length > 0) trail = []; return }
  const now: Step = { page, key: page === 'app' ? appKey : skillKey }
  if (same(trail.at(-1), now)) return
  // Back, by the page's own button or the browser's, takes the last step off again.
  trail = same(trail.at(-2), now) ? trail.slice(0, -1) : [...trail, now]
}
follow()
useUi.subscribe(follow)

/** The key of the connector whose own page the connect dialog sits over, or null: it sits over the list, or isn't open. */
export const useConnectOver = (): string | null => useSyncExternalStore(useUi.subscribe, () => over)

/** Closes the connect dialog, onto the page it sits over. */
export function closeConnect(): void {
  const { go } = useUi.getState()
  if (over !== null) go('app', { appKey: over })
  else go('apps')
}

/** The page this one was opened from, or null when that's the list (or it's gone since). */
export function useOpenedFrom(): { name: string; open: () => void } | null {
  const { agent, data } = useCtx()
  const from = useSyncExternalStore(useUi.subscribe, () => trail.at(-2))
  if (from === undefined) return null
  const { openTool, openSkill } = useUi.getState()
  if (from.page === 'skill') {
    const skill = skillBySlug(data, agent, from.key)
    return skill === undefined ? null : { name: skillTitle(skill), open: () => openSkill(from.key) }
  }
  const name = Object.hasOwn(data.tools.details, from.key) ? data.tools.details[from.key]!.name : data.tools.channels.find(c => c.key === from.key)?.name
  return name === undefined ? null : { name, open: () => openTool(from.key) }
}
