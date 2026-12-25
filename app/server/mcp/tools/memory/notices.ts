// The bell for team facts that wait for an admin: one to the admins a day, however many wait, and one to whoever
// proposed a fact once an admin decided on it. A bell that can't be written is logged and never undoes the change it
// tells of.
import { boundBody } from '../../../../shared/notify/bound.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { runBatch, stmt, storage } from '../../../db/sql.ts'
import type { Stmt } from '../../../db/sql.ts'
import { addNotice } from '../../../notices/store.ts'
import type { NoticeInput } from '../../../notices/store.ts'
import { NOTICE_TEMPLATES } from '../../../notices/templates.ts'
import { safeError } from '../../../safe-error.ts'
import { SOMETHING_WAITS } from './store.ts'
import type { Fact } from './store.ts'

/** Settings > Team memory, where what waits is decided and what counts is listed. */
const LINK: NoticeInput['link'] = { to: 'page', page: 'approvals', settings: 'team-memory' }
const WAITING_ID = 'mw_'
/** The first id past every waiting bell's (`` ` `` follows `_`), so they are read as one range of the primary key. */
const WAITING_ID_END = 'mw`'

const NONE_WAITS = `NOT EXISTS (SELECT 1 FROM memories m WHERE ${SOMETHING_WAITS})`

async function logged(kind: string, memoryId: string | null, write: () => Promise<unknown>): Promise<void> {
  try {
    await write()
  } catch (err) {
    console.error({ event: 'memory_notice_failed', kind, memoryId, error: safeError(err) })
  }
}

/** What the proposer reads: the decision, with the words it was about, and what the team uses `now`. */
function decisionWords(was: Fact, approved: boolean | 'replaced', now: Fact): string {
  const p = was.pending
  if (approved === 'replaced') {
    const what = p?.text === null ? 'Your request to retire it was replaced by a newer change' : `A newer change replaced yours: "${p?.text ?? was.text}"`
    return `${what}. The newer one waits for an admin's OK, and the team still uses: "${now.text}"`
  }
  if (p === null) return approved ? `Approved. It counts for the team now: "${was.text}"` : `Not approved: "${was.text}"`
  if (p.text === null) return approved ? `Approved. The team no longer uses: "${was.text}"` : `Not approved, so the team still uses: "${now.text}"`
  if (approved) return `Approved. The team's rule now says: "${p.text}"`
  const uses = now.status === 'forgotten' ? 'The team no longer uses' : now.text === was.text ? 'The team still uses' : "The team's rule now says"
  return `Not approved: "${p.text}". ${uses}: "${now.text}"`
}

export interface MemoryNotices {
  /**
   * Something waits: today's bell to the admins (its id is the UTC day, so a second fact the same day adds none). A bell
   * that was settled because nothing waited any more is news again: it comes back unread, still the day's only one.
   */
  somethingWaits(nowMs: number): Promise<void>
  /** Once no team fact waits any more, the admins' bells that said one did turn read. While one waits this changes nothing. */
  settleWaiting(nowMs: number): Promise<void>
  /**
   * An admin decided on `was`, or ended what waited on it another way (`now`: the fact after that; `replaced`: by a newer
   * proposal, so nothing is decided yet): a bell to who proposed it, unless that is the admin themselves or a routine.
   */
  decided(was: Fact, d: { approved: boolean | 'replaced'; by: string; nowMs: number; now?: Fact }): Promise<void>
}

export function memoryNotices({ db }: { db: D1Database }): MemoryNotices {
  const prepare = (s: Stmt) => db.prepare(s.sql).bind(...s.params)
  return {
    somethingWaits: nowMs => logged('memory_waiting', null, () => {
      const id = `${WAITING_ID}${new Date(nowMs).toISOString().slice(0, 10)}`
      return storage('D1', () => db.batch([
        prepare(stmt('DELETE FROM notice_reads WHERE notice_id = ? AND EXISTS (SELECT 1 FROM notices WHERE id = ? AND waiting = 0)', id, id)),
        prepare(stmt('UPDATE notices SET waiting = 1, at_ms = ? WHERE id = ? AND waiting = 0', nowMs, id)),
        addNotice(db, { id, audience: 'admins', template: 'memory_waiting', fields: {}, icon: 'task_alt', waiting: true, link: LINK, atMs: nowMs }),
      ]))
    }),

    settleWaiting: nowMs => logged('memory_waiting', null, () => runBatch(db, [
      stmt(
        `INSERT OR IGNORE INTO notice_reads (member_id, notice_id, at_ms)
         SELECT m.id, n.id, ? FROM notices n JOIN members m ON m.kind = 'person' AND m.role = 'admin'
         WHERE n.id >= ? AND n.id < ? AND n.waiting = 1 AND ${NONE_WAITS}`,
        nowMs, WAITING_ID, WAITING_ID_END,
      ),
      stmt(`UPDATE notices SET waiting = 0 WHERE id >= ? AND id < ? AND waiting = 1 AND ${NONE_WAITS}`, WAITING_ID, WAITING_ID_END),
    ])),

    async decided(was, { approved, by, nowMs, now }) {
      const to = was.pending?.by ?? was.createdBy
      if (to === by || to === SYSTEM_MEMBER_ID) return
      await logged('memory_decided', was.id, () => {
        const body = boundBody(decisionWords(was, approved, now ?? was), { escape: false, max: NOTICE_TEMPLATES.memory_decided!.body!.max })
        if (!body.ok) throw new Error(`memory notice body refused: ${body.reason}`)
        return storage('D1', () => addNotice(db, {
          id: `md_${was.id}_${was.rev}`, audience: 'member', audienceMemberId: to, template: 'memory_decided', fields: {}, body: body.text,
          icon: 'task_alt', link: LINK, atMs: nowMs,
        }).run())
      })
    },
  }
}
