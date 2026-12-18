// The open questions asked of this person, kept live while a chat shows one: the composer asks the one its chat waits on
// (ComposerQuestion.tsx), and the thread's card stays out of the way until it settles (ChatQuestion.tsx). Read when the
// first of them mounts, on each `question.updated`, a live notice that Approvals changed, the socket coming back and a
// change in the bell's list (the demo's only signal: it says a question was asked or answered there). An answer made in
// this tab, and a Skip, take a question out at once, before any read says so; both last for the tab's life.
import { useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { Question } from '../../agent/types'
import { openQuestions } from '../approvals/open-questions'
import { isChoiceCard } from '../../../shared/library-delete-card'

/** What the last read gave, less the questions answered here; null until the first read lands. */
let list: readonly Question[] | null = null
let read: readonly Question[] | null = null
/** Answered in this tab: never shown as waiting again, even by a read that started before the answer. */
const answered = new Set<string>()
/** Skipped in this tab: still waiting on Approvals, no longer asked in the composer. */
const skipped = new Set<string>()
const listeners = new Set<() => void>()
let unwatch: (() => void) | null = null

function publish() {
  list = read === null ? null : read.filter(q => !answered.has(q.id))
  listeners.forEach(l => l())
}

function readAgain() {
  openQuestions().then(
    l => { read = l; publish() },
    (e: unknown) => console.warn('Inhouse: could not read the questions.', e),
  )
}

function watch(): () => void {
  readAgain()
  let notices = agent.listNotifications()
  const offs = [
    agent.onQuestionUpdated(() => readAgain()),
    agent.onApprovalsChanged(() => readAgain()),
    agent.onLink(state => { if (state === 'live') readAgain() }),
    agent.subscribe(() => {
      const next = agent.listNotifications()
      if (next === notices) return
      notices = next
      readAgain()
    }),
  ]
  return () => offs.forEach(off => off())
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  unwatch ??= watch()
  return () => {
    listeners.delete(l)
    if (listeners.size === 0 && unwatch !== null) { unwatch(); unwatch = null }
  }
}

/** The open questions asked of this person, or null before the first read. */
export function useWaitingQuestions(): readonly Question[] | null {
  return useSyncExternalStore(subscribe, () => list)
}

/** A question answered in this tab (or found settled by an answer refused here) leaves the list now. */
export function settledHere(id: string): void {
  answered.add(id)
  publish()
}

/** Skipped in this tab: the thread draws its card again, so it can still be answered there (ChatQuestion.tsx). */
export const isSkipped = (id: string): boolean => skipped.has(id)

/** Skip: the composer stops asking it; it still waits on Approvals, and the thread draws its card. */
export function skip(id: string): void {
  skipped.add(id)
  publish()
}

/**
 * The question the composer asks in this chat: the newest open one its turn waits on, not skipped. A connect card stays
 * in the thread (its Connect opens a sign-in, not an answer), and so does a Library delete card (it lists its files);
 * neither takes words.
 */
export function composerQuestion(questions: readonly Question[] | null, chatId: string): Question | null {
  return questions?.findLast(q => q.chatId === chatId && !isChoiceCard(q) && !skipped.has(q.id)) ?? null
}
