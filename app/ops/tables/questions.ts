// Stage 1 M2-Q's store: the questions the agent asked a person. A question names who it was asked of (a member
// id, or `admins`) and who answered; the agent's words and the chosen option are the chat's content. So is
// `delete_json` (0916), a Library delete card's files: their ids, names, types and sizes, which may name a person, as any
// file name may. An open question never goes by age: retention ages a question by when it left `open`.
import type { TableEntry } from './types.ts'

export const questionTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'questions', retention: 'retention_period', personKeys: ['asked_of', 'answered_by'], export: true },
  { kind: 'd1', name: 'questions_fts', retention: 'retention_period', personKeys: [], export: false, derived: { from: ['questions'] } },
]
