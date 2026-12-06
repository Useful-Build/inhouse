// The store's approval actions: approve, take back, undo a handled card, pause.
import { agent } from '../agent'
import { problemById } from './derive'
import type { SetUi, GetUi, UiActions } from './store-types'
import { logFailure, TOO_LATE } from './store-helpers'
import { toastHelpers } from './store-toasts'

export function approvals(set: SetUi, get: GetUi, { showHeld, showToast, dismissToast, settleHolds }: ReturnType<typeof toastHelpers>): Pick<UiActions, 'approve' | 'unapprove' | 'undoHandled' | 'togglePause'> {
  return {
    approve: id => {
      set({ editing: null })
      return agent.approve(id).then(({ held, doneText }) => {
        // A held approval's toast stays until it goes out (no timer): pausing it would promise an Undo the agent no longer honours.
        if (held) showHeld([id], [id])
        else showToast(doneText, { undo: () => get().unapprove(id), key: `approve:${id}` })
        return null
      }, (e: unknown) => {
        logFailure('could not approve')(e)
        return e instanceof Error && e.message ? e.message : 'Something went wrong.'
      })
    },
    unapprove: id => {
      if (agent.getSnapshot().sent[id] && !problemById(agent.read(), id).draft.rev) {
        dismissToast(`approve:${id}`)
        showToast(TOO_LATE, { icon: 'info' })
        return
      }
      agent.undo(id).catch(logFailure('could not undo the approval'))
      dismissToast(`approve:${id}`)
      settleHolds()
    },
    undoHandled: id => {
      agent.undoHandled(id).then(text => showToast(text, { undo: () => { agent.redoHandled(id).catch(logFailure('could not redo')) } }), logFailure('could not undo'))
    },
    togglePause: () => {
      // U-17: each toast once the agent took the change; a refusal has its own notice.
      if (agent.getSnapshot().paused) { agent.resume().then(() => showToast('Your Inhouse agent is running again', { ms: 4000 }), logFailure('could not resume')); return }
      agent.pause().then(() => showToast('Your Inhouse agent is paused. Chats, routines and jobs are stopped.', { undo: () => { agent.resume().catch(logFailure('could not resume')) } }), logFailure('could not pause'))
    },
  }
}
