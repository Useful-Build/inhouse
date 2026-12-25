// A demo script's `question` part before it is asked: it has no question yet, as a routine part has no id before it is
// saved, and mock-chat.ts makes the question as the part is emitted. The part's id says which: `''` one question, `*` a
// card of several, or a Library delete card's marker with the ids of the files to delete. Its own small file: the
// script and the engine both read it, and neither loads the other's sample data.
import type { MessagePart } from '../../shared/contract/chat'

const PENDING_DELETE = 'delete:'

/** The id of a pending Library delete card for these files. */
export const pendingDelete = (fileIds: readonly string[]): string => `${PENDING_DELETE}${fileIds.join(',')}`

/** The file ids of a pending delete card, or null for any other question part's id. */
export const pendingDeleteIds = (questionId: string): string[] | null => (questionId.startsWith(PENDING_DELETE) ? questionId.slice(PENDING_DELETE.length).split(',') : null)

export const isPendingQuestion = (p: MessagePart): p is Extract<MessagePart, { type: 'question' }> =>
  p.type === 'question' && (p.questionId === '' || p.questionId === '*' || pendingDeleteIds(p.questionId) !== null)
