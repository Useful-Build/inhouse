// The hook over the Slack store (store.ts). One store for the Tools list and the Slack page, so going between them shows what
// was read last while it's read again.
import { useSyncExternalStore } from 'react'
import { agent } from '../../../agent'
import { useResetOnRestore } from '../../../lib/use-reset-on-restore'
import { useUi } from '../../../state/store'
import { useLiveRead } from '../../../state/store-hooks'
import { leaveFor } from '../connect/leave'
import { createSlackStore } from './store'

export const slackStore = createSlackStore({
  slack: agent.slack, leave: leaveFor,
  toast: (text, failed, undo) => useUi.getState().showToast(text, { key: 'slack', ...(failed ? { icon: 'info', tier: 'error' } : {}), ...(undo ? { undo } : {}) }),
})

/** Reads when the page opens and when the tools change (a save names them, in this tab or another). */
export function useSlack() {
  const state = useSyncExternalStore(slackStore.subscribe, slackStore.getSnapshot)
  useLiveRead(['tools'], slackStore.read, { hold: state.busy !== null })
  useResetOnRestore(slackStore.restored)
  return state
}
