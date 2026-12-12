// The questions part of a person's deletion. Questions asked of the person go. A question asked of every admin stays,
// and keeps who answered it (pseudonymous once their row is), but an answer typed in their own words can name them or
// carry their details, so it is replaced with a fixed placeholder; an answer that is one of the question's options stays.
// (The table's CHECKs tie `answer` to `answered_by` and an answered state, so the text is replaced, never cleared.)
// A card of several questions keeps each answer in `answers_json` (the first is `answer` too): each one typed in the
// person's own words, not one of its own question's options, is replaced there the same way.
import { stmt } from '../../server/db/sql.ts'

export const ANSWER_REMOVED = 'Answer removed'

/** The person's own-words answers on questions of one asked of every admin: not one of the options, not yet replaced. */
const OWN_WORDS = `FROM questions WHERE asked_as = 'admins' AND answered_by = ? AND answer <> ? AND answers_json IS NULL
  AND NOT EXISTS (SELECT 1 FROM json_each(questions.options_json) WHERE value = questions.answer)`

/** Whether a card's answer `a` (a `json_each` row of `answers_json`, beside its step `s`) is one of its question's options. */
const IS_OPTION = "EXISTS (SELECT 1 FROM json_each(s.value, '$.options') o WHERE o.value = a.value)"
const STEPS_OF = 'FROM json_each(questions.answers_json) a JOIN json_each(questions.steps_json) s ON s.key = a.key'
/** Cards of several questions asked of every admin with an answer of the person's own words not yet replaced. */
const CARD_OWN_WORDS = `FROM questions WHERE asked_as = 'admins' AND answered_by = ? AND answers_json IS NOT NULL
  AND EXISTS (SELECT 1 ${STEPS_OF} WHERE a.value <> ? AND NOT ${IS_OPTION})`

export function questionStatements(memberId: string) {
  return {
    count: [
      stmt('SELECT COUNT(*) AS n FROM questions WHERE asked_of = ?', memberId), stmt(`SELECT COUNT(*) AS n ${OWN_WORDS}`, memberId, ANSWER_REMOVED),
      stmt(`SELECT COUNT(*) AS n ${CARD_OWN_WORDS}`, memberId, ANSWER_REMOVED),
    ],
    run: [
      stmt('DELETE FROM questions WHERE asked_of = ?', memberId),
      stmt(`UPDATE questions SET answer = ? WHERE id IN (SELECT id ${OWN_WORDS})`, ANSWER_REMOVED, memberId, ANSWER_REMOVED),
      // Both columns from the row as it was: `answer` is the first answer, replaced when that one is the person's own words.
      stmt(`UPDATE questions SET
          answers_json = (SELECT json_group_array(CASE WHEN ${IS_OPTION} THEN a.value ELSE ? END ORDER BY a.key) ${STEPS_OF}),
          answer = (SELECT CASE WHEN ${IS_OPTION} THEN a.value ELSE ? END ${STEPS_OF} WHERE a.key = 0)
        WHERE id IN (SELECT id ${CARD_OWN_WORDS})`, ANSWER_REMOVED, ANSWER_REMOVED, memberId, ANSWER_REMOVED),
    ],
  }
}
