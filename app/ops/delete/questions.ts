// The questions part of a person's deletion. Questions asked of the person go. A question asked of every admin stays,
// and keeps who answered it (pseudonymous once their row is), but an answer typed in their own words can name them or
// carry their details, so it is replaced with a fixed placeholder; an answer that is one of the question's options stays.
// (The table's CHECKs tie `answer` to `answered_by` and an answered state, so the text is replaced, never cleared.)
import { stmt } from '../../server/db/sql.ts'

export const ANSWER_REMOVED = 'Answer removed'

/** The person's own-words answers on questions asked of every admin: not one of the options, not yet replaced. */
const OWN_WORDS = `FROM questions WHERE asked_as = 'admins' AND answered_by = ? AND answer <> ?
  AND NOT EXISTS (SELECT 1 FROM json_each(questions.options_json) WHERE value = questions.answer)`

export function questionStatements(memberId: string) {
  return {
    count: [stmt('SELECT COUNT(*) AS n FROM questions WHERE asked_of = ?', memberId), stmt(`SELECT COUNT(*) AS n ${OWN_WORDS}`, memberId, ANSWER_REMOVED)],
    run: [
      stmt('DELETE FROM questions WHERE asked_of = ?', memberId),
      stmt(`UPDATE questions SET answer = ? WHERE id IN (SELECT id ${OWN_WORDS})`, ANSWER_REMOVED, memberId, ANSWER_REMOVED),
    ],
  }
}
