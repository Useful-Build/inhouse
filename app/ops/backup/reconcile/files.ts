// Step 3c of a restore: the restored `library_marks` are the backup's, so a file someone put back from the trash after
// the backup would be in the trash again, and past its 30 days it goes for good, bytes included: by the deletion-log
// replay, or by the first nightly run after the switch. The re-appended audit lines name every file deleted or put back
// (`library.deleted`, `library.restored`, server/files/store.ts), so each mark the backup holds is set to what its file's
// last line says. A file first deleted after the backup has no mark here and comes back, as all work since the backup
// goes. So does an upload still `pending` here: its type, size and hash were written when it finished, after the backup.
// Idempotent: a mark already in that state is left alone.
import { runBatch, stmt } from '../../../server/db/sql.ts'

export async function reapplyFileMarks(target: D1Database, afterId: number): Promise<void> {
  await runBatch(target, [stmt(
    // The columns beside MAX(l.id) are that line's (https://www.sqlite.org/lang_select.html#bareagg).
    `WITH last AS (
        SELECT f.value AS file_id, MAX(l.id), CASE l.action WHEN 'library.deleted' THEN l.at_ms END AS at_ms, CASE l.action WHEN 'library.deleted' THEN l.actor_id END AS by
        FROM audit_log l, json_each(l.args_json, '$.fileIds') f
        WHERE l.id > ? AND l.action IN ('library.deleted', 'library.restored') GROUP BY f.value)
      UPDATE library_marks SET deleted_at_ms = last.at_ms, deleted_by = last.by, rev = rev + 1
      FROM last WHERE last.file_id = library_marks.file_id AND library_marks.deleted_at_ms IS NOT last.at_ms`, afterId)])
}
