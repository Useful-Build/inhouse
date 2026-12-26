// Asking a question again in place of its answer (Regenerate, an edited question), and the Undo that brings the old answer back.
import { agent } from '../agent'
import type { shownIds } from './store-sends'
import { TURN_ID, hideIds, logFailure, turnOfId, unhideIds } from './store-helpers'
import { openChatKey, own } from './store-types'
import type { ChatAdds, GetUi, SetUi, UiActions } from './store-types'

interface Deps {
  ids: ReturnType<typeof shownIds>
  dropEdit: (chatId: string) => void
  stopLive: (chatId: string) => boolean
  parkRun: (chatId: string, note: boolean) => void
  updateChat: (chatId: string, fn: (c: ChatAdds) => ChatAdds) => void
  showToast: UiActions['showToast']
  /** Whether a send of the chat is still on its way. */
  pending: (chatId: string) => boolean
}

export function regenerateAction(get: GetUi, set: SetUi, { ids, dropEdit, stopLive, parkRun, updateChat, showToast, pending }: Deps): UiActions['regenerate'] {
  return (hideIdList, question, keepsCards = false) => {
    const open = openChatKey(get(), agent.read())
    if (open === null) throw new Error('regenerate: no chat is open.')
    // An edit open here ends first, so the composer kept below is the one from before it (F).
    dropEdit(open)
    const s0 = get()
    const chatId = open
    // The run that wrote the old answer, so the agent updates what it made (a routine, a skill) instead of adding one.
    const replaces = s0.extras.find(m => m.role === 'agent' && hideIdList.includes(m.id) && TURN_ID.test(m.trace))
    // The run that wrote it, when this page saw it (a run id, which is all the agent takes); after a reload nothing here knows it, so none is sent.
    const replacesRun = replaces?.role === 'agent' ? own(s0.views, chatId)?.turns[replaces.trace]?.runId || undefined : undefined
    // Any turn of the question it takes the place of, from the messages' own ids, so also after a reload: the cards hidden
    // with it are withdrawn. They stay withdrawn after an Undo (the new question's card may have gone out by then), and say so.
    const replacesTurn = keepsCards ? undefined : hideIdList.map(turnOfId).find(t => t !== undefined)
    // The routine the replaced run made, if it still stands: if the new answer makes none, the agent deletes it, and Undo
    // brings it back (one the person had deleted already stays deleted). Only that run's: a later turn's routine is
    // hidden with the tail but stays live, so the person can delete it themselves, and Undo mustn't bring that back.
    const was = agent.getSnapshot().routinesDeleted
    const routines = s0.extras.flatMap(m => (m.role === 'agent' && replacesRun !== undefined && replaces?.role === 'agent' && m.trace === replaces.trace && hideIdList.includes(m.id) && m.part.type === 'routine' && !was[m.part.routine.id] ? [m.part.routine.id] : []))
    // The question goes with its own quote and files; the composer's draft stays as it is.
    set(s => ({ hidden: hideIds(s.hidden, hideIdList) }))
    // It takes the old answer's place, so it goes ahead of a message still waiting to be sent.
    void get().ask(question.text, { replacesRun, replacesTurn, quote: question.quote, atts: question.atts, ...(pending(chatId) ? { priority: 'now' as const } : {}) })
    // ask() has added the question before its first await: it is the newest message of the open chat.
    const askedFirst = get().extras.at(-1)?.id
    // Undo brings the old turn back and drops the new question with whatever it answered so far, wherever the chat is now.
    const undo = () => {
      const deleted = agent.getSnapshot().routinesDeleted
      for (const id of routines) if (deleted[id]) agent.restoreRoutine(id).catch(logFailure('could not restore the routine'))
      const u = get()
      const now = openChatKey(u, agent.read()) === chatId ? u.extras : own(u.stash, chatId)?.extras ?? []
      // The question may have taken its stable id since it was asked.
      const asked = askedFirst === undefined ? undefined : ids.now(askedFirst)
      const at = now.findIndex(m => m.id === asked)
      if (askedFirst !== undefined) ids.takeBack(askedFirst)
      // Still answering it (no newer question): stop that turn, with no stopped note. A message waiting behind it goes on in
      // the same run, so that run is still followed; with none, the run is dropped.
      const waiting = () => (own(get().runs, chatId)?.sent.length ?? 0) > 0 || own(get().queued, chatId)?.some(x => !x.paused) === true
      if (at >= 0 && !now.some((m, j) => j > at && m.role === 'user') && stopLive(chatId) && !waiting()) parkRun(chatId, false)
      updateChat(chatId, c => {
        const i = c.extras.findIndex(m => m.id === asked)
        if (i < 0) return { ...c, hidden: unhideIds(c.hidden, hideIdList) }
        const end = c.extras.findIndex((m, j) => j > i && m.role === 'user')
        return { extras: [...c.extras.slice(0, i), ...(end < 0 ? [] : c.extras.slice(end))], hidden: unhideIds(c.hidden, hideIdList) }
      })
    }
    showToast('Asking again', { icon: 'refresh', undo })
  }
}
