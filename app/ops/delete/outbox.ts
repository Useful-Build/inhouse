// The actions part of a person's deletion. Actions the person asked for go. An action someone else asked for stays, but a
// change note the person wrote on it is their own words, so it is cleared: the card then reads as a plain No.
import { stmt } from '../../server/db/sql.ts'

export function outboxStatements(memberId: string) {
  return {
    count: stmt('SELECT COUNT(*) AS n FROM outbox_actions WHERE asked_by = ? OR change_note_by = ?', memberId, memberId),
    run: [
      stmt('DELETE FROM outbox_actions WHERE asked_by = ?', memberId),
      stmt('UPDATE outbox_actions SET change_note = NULL, change_note_by = NULL WHERE change_note_by = ?', memberId),
    ],
  }
}
