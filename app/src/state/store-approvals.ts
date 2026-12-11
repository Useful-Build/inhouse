// The store's approval actions: approve, undo a handled card, pause.
import { agent } from '../agent'
import type { SetUi, UiActions } from './store-types'
import { logFailure } from './store-helpers'
import { toastHelpers } from './store-toasts'

/** The toast key of an approval: its sent notice (store.ts) replaces the approval's own toast instead of adding one. */
export const approvalToastKey = (id: string): string => `approve:${id}`

export function approvals(set: SetUi, { showToast }: ReturnType<typeof toastHelpers>): Pick<UiActions, 'approve' | 'undoHandled' | 'togglePause'> {
  return {
    approve: id => {
      set({ editing: null })
      // An approval goes out at once (no hold or Undo since 2026-12-11).
      return agent.approve(id).then(({ doneText }) => {
        showToast(doneText, { key: approvalToastKey(id) })
        return null
      }, (e: unknown) => {
        logFailure('could not approve')(e)
        return e instanceof Error && e.message ? e.message : 'Something went wrong.'
      })
    },
    undoHandled: id => {
      agent.undoHandled(id).then(text => showToast(text, { undo: () => { agent.redoHandled(id).catch(logFailure('could not redo')) } }), logFailure('could not undo'))
    },
    togglePause: () => {
      // U-17: each toast once the agent took the change; a refusal has its own notice.
      if (agent.getSnapshot().paused) { agent.resume().then(() => showToast('Your Inhouse agent is running again', { ms: 4000 }), logFailure('could not resume')); return }
      agent.pause().then(() => showToast('Your Inhouse agent is paused. Tasks, routines and jobs are stopped.', { undo: () => { agent.resume().catch(logFailure('could not resume')) } }), logFailure('could not pause'))
    },
  }
}
