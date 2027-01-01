// The question the demo agent asks in a chat when the person asks to be asked (actions.json `chatQuestion`): an open question
// made as it is asked, answered in its card or on Approvals like the seeded ones (mock-actions.ts holds it with them).
import actionsRaw from '@sample/actions.json'
import { instantOf as instant } from '../lib/format'
import { inOwnWords } from '../../shared/question-answers'
import type { LibraryDeleteCard } from '../../shared/contract/questions'
import { LIBRARY_DELETE, LIBRARY_DELETE_OPTIONS, libraryDeleteQuestion } from '../../shared/library-delete-card'
import { pendingDeleteIds } from './mock-pending-question'
import type { LibraryFile, Question } from './types'

const raw = actionsRaw as {
  chatQuestion: { question: string; options: string[]; next: Record<string, string>; nextInOwnWords: string }
  chatQuestions: { steps: { question: string; options: string[] }[]; next: string }
}
const { question, options, next, nextInOwnWords } = raw.chatQuestion
const cardSteps = raw.chatQuestions.steps

/** Whether the demo agent asked this question in a chat (`chatQuestion`), not one of the seeded ones. */
export const isChatAsked = (q: Pick<Question, 'id'>): boolean => q.id.startsWith('q_demoChatAsk')

/**
 * The `n`th question asked in a chat (its id is its own: `q_` and 22 characters), open for 7 days as the server's are.
 * `card`: the card of several questions (`chatQuestions`) in place of the one question.
 */
export function chatQuestion(n: number, chatId: string, nowMs: number, card = false): Question {
  const first = card ? cardSteps[0]! : { question, options }
  return {
    id: `q_demoChatAsk${String(n).padStart(11, '0')}`, state: 'open', ...first, ...(card ? { steps: cardSteps } : {}), chatId,
    askedAt: instant(nowMs), expiresAt: instant(nowMs + 7 * 86_400_000), answer: null, answeredBy: null, answeredAt: null,
  }
}

/**
 * The `n`th question asked in a chat, from a script's pending `question` part (mock-pending-question.ts): the one
 * question, the card of several, or a Library delete card for the files `library` lists live (the product's
 * library_delete card: Delete or Keep).
 */
export function pendingQuestion(n: number, chatId: string, nowMs: number, pending: string, library: () => readonly Pick<LibraryFile, 'id' | 'name' | 'type' | 'size'>[]): Question {
  const deletes = pendingDeleteIds(pending)
  if (deletes === null) return chatQuestion(n, chatId, nowMs, pending === '*')
  // Each file as the Library lists it now; one that is deleted or unknown is left out.
  const files = deletes.flatMap(id => library().filter(f => f.id === id).map(f => ({ id, name: f.name, type: f.type, size: f.size })))
  return { ...chatQuestion(n, chatId, nowMs), question: libraryDeleteQuestion(files.length), options: [...LIBRARY_DELETE_OPTIONS], libraryDelete: { files } }
}

/** The ids of the files the person's Delete on a delete card deletes; none for Keep, or for any other question. */
export const deletedBy = (q: Pick<Question, 'answer' | 'libraryDelete'>): string[] => (q.libraryDelete !== undefined && q.answer === LIBRARY_DELETE ? q.libraryDelete.files.map(f => f.id) : [])

const namesOf = (card: LibraryDeleteCard): string => (card.files.length === 1 ? card.files[0]!.name : `${card.files.length} files`)

/** What the demo agent says in the turn an answer to its chat question resumes (mock-chat.ts `resume`). */
export function chatQuestionReply(q: Pick<Question, 'answer' | 'options' | 'steps' | 'libraryDelete'>): string {
  if (q.answer === null) throw new Error('chatQuestionReply: the question has no answer')
  if (q.libraryDelete !== undefined) {
    return q.answer === LIBRARY_DELETE ? `Done. I deleted ${namesOf(q.libraryDelete)} from the Library.` : `Nothing was deleted. ${namesOf(q.libraryDelete)} ${q.libraryDelete.files.length === 1 ? 'is' : 'are'} still in the Library.`
  }
  if (q.steps !== undefined) return raw.chatQuestions.next
  return inOwnWords(q) ? nextInOwnWords : next[q.answer]!
}
