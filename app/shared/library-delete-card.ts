// The Library delete card's own words, which the server (server/questions/library-delete.ts), the card
// (src/screens/approvals/LibraryDeleteBody.tsx) and the demo's agent all use: its two answers, and its question.
import type { Question } from './contract/questions.ts'

/** The card's two answers, in this order. Only `LIBRARY_DELETE` deletes anything. */
export const LIBRARY_DELETE = 'Delete'
export const LIBRARY_KEEP = 'Keep'
export const LIBRARY_DELETE_OPTIONS: readonly string[] = [LIBRARY_DELETE, LIBRARY_KEEP]

/** The card's question: how many files, never a name (the names are the list under it, shown as data). */
export const libraryDeleteQuestion = (files: number): string => (files === 1 ? 'Delete this file from the Library?' : `Delete these ${files} files from the Library?`)

/**
 * A card with its own body and its own two answers (a connect card, a Library delete card): it is answered in the
 * thread or on Approvals with one of them, never in the composer and never in the person's own words.
 */
export const isChoiceCard = (q: Pick<Question, 'connect' | 'libraryDelete'>): boolean => q.connect !== undefined || q.libraryDelete !== undefined

/** The ids of the files the person's Delete on a delete card deletes; none for Keep, or for any other question. */
export const deletedByAnswer = (q: Pick<Question, 'answer' | 'libraryDelete'>): string[] => (q.libraryDelete !== undefined && q.answer === LIBRARY_DELETE ? q.libraryDelete.files.map(f => f.id) : [])
