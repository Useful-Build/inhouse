// What R's deletion-log replay (ops/backup/reconcile/replay.ts) needs from C1 to repeat C1's deletions after a restore
// (#346 review H1). Reconcile calls a retention run's custom stores through `replayRetention`, and a person
// run's chat cascade and bell through `personRunners` (R's `PersonRunner` shape; the BrandAgent's runner is R's own
// `brandAgentRunner`). Both apply rules, so each is idempotent and safe to repeat. Logged ids only ever narrow one: a
// chat or a Library file goes again when the logged run removed it and the rule still says so.
import type { KeyedBucket } from '../../../server/db/r2-keys.ts'
import { runBatch } from '../../../server/db/sql.ts'
import type { Stmt } from '../../../server/db/sql.ts'
import { outboxStatements } from '../../delete/outbox.ts'
import { noticeStatements } from '../../delete/person.ts'
import { questionStatements } from '../../delete/questions.ts'
import { RestoreRefusal } from '../../backup/errors.ts'
import type { PersonRunner } from '../../backup/reconcile/replay.ts'
import { deleteChatRows, quietChats } from './brand-agent-storage.ts'
import { cascadeRowStatements, chatIds, deleteCascadeObjects, ownedBy } from './chat-cascade.ts'
import { MAX_LIMIT, RETENTION_JOBS, SERVED_BY } from './retention-jobs.ts'
import type { AgeTag, JobContext, JobPlan, LoggedCutoff } from './retention-jobs.ts'

/**
 * The live bucket, where most of a replay's objects are long gone: a delete names only the keys still there, and is no
 * call at all when none is, so a rehearsal that must delete nothing stops only at an object that is there. The jobs only
 * list and delete.
 */
const present = (bucket: KeyedBucket): KeyedBucket => ({
  list: (options?: R2ListOptions) => bucket.list(options),
  async delete(keys: string | string[]) {
    const asked = [keys].flat()
    const heads = await Promise.all(asked.map(key => bucket.head(key)))
    const there = asked.filter((_, i) => heads[i] !== null)
    if (there.length > 0) await bucket.delete(there)
  },
} as Pick<KeyedBucket, 'list' | 'delete'> as KeyedBucket)

/**
 * Repeats `store`'s custom retention job at the cutoffs one logged run wrote for it (`age` tags included), in rounds
 * until nothing is left past them: no limit, no clock. A store another store's job serves replays as nothing (that
 * job's store carries the cutoffs). Throws `RestoreRefusal` on a store with no job, a missing cutoff, or a busy
 * BrandAgent chat or unsafe ended run.
 * `only` (`chats`, `chat_files`, `library_uploads`): the ids the logged run removed. Only those go, each checked against the
 * cutoffs again. Any other row past them was put back from the trash or used again since the backup, and its bytes are live.
 */
export async function replayRetention(store: string, deps: { db: D1Database; bucket: KeyedBucket; sql?: SqlStorage }, cutoffs: readonly Omit<LoggedCutoff, 'store'>[], only?: readonly string[]): Promise<Record<string, number>> {
  const job = RETENTION_JOBS[store]
  if (job === undefined) {
    if (SERVED_BY[store] !== undefined) return {}
    throw new RestoreRefusal('deletion_log_invalid', `replay: ${store} has no retention job`)
  }
  const fixed = Object.fromEntries(cutoffs.map(c => [c.age ?? 'own', c.cutoffMs])) as Partial<Record<AgeTag, number>>
  // The chat job checks each id twice in its BrandAgent safety query.
  const limit = store === 'chats' && deps.sql ? Math.floor(MAX_LIMIT / 2) : MAX_LIMIT
  const ctx: JobContext = { db: deps.db, bucket: present(deps.bucket), sql: deps.sql, atMs: null, cutoffMs: fixed.own ?? null, cutoffs: fixed, limit, replay: true }
  const removed: Record<string, number> = {}
  const run = async (plan: JobPlan) => {
    for (const [s, n] of Object.entries(await job.run(ctx, plan, async () => {}))) removed[s] = (removed[s] ?? 0) + n
  }
  if (only !== undefined) {
    // At least once: a run that names none still has its cutoffs checked.
    for (let i = 0; i === 0 || i < only.length; i += limit) await run({ units: only.slice(i, i + limit), counts: {}, cutoffs: [], more: false })
    return removed
  }
  const blocked: string[] = []
  for (;;) {
    const plan = await job.plan(ctx)
    if (plan.blocked?.length) blocked.push(...plan.blocked)
    if (plan.units.length > 0) await run(plan)
    if (!plan.more) break
    ctx.after = plan.nextAfter ?? (plan.units.length > 0 ? plan.units[plan.units.length - 1] : ctx.after)
  }
  if (blocked.length > 0) {
    const uniq = [...new Set(blocked)]
    throw new RestoreRefusal('replay_stopped', `${store}: ${uniq.length} busy (${uniq[0]})`)
  }
  return removed
}

/** Reapply the object side of one logged chat cascade round, even if D1 has already lost those chats. */
export function replayChatRows(sql: SqlStorage, ids: readonly string[]): boolean {
  if (quietChats(sql, ids).length !== ids.length) return false
  deleteChatRows(sql, ids)
  return true
}

/**
 * C1's custom person-deletion parts as R's runners, by store: `chats` runs the chat cascade over the person's own chats
 * (objects first, then one batch, children first); the stores the cascade serves answer nothing done; `notices` deletes
 * the person's member notices after all their reads; `questions` deletes the questions asked of them and replaces their
 * own-words answers on those asked of every admin; `outbox_actions` deletes the actions they asked for and clears the
 * change notes they wrote on others'. `ok` counts rows and objects removed.
 */
export function personRunners(deps: { db: D1Database; bucket: KeyedBucket }): Readonly<Record<string, PersonRunner>> {
  const served: PersonRunner = { async deletePerson() { return { ok: 0 } } }
  /** Runs the statements as one batch and counts the rows they removed. */
  const gone = async (statements: readonly Stmt[]): Promise<number> => {
    const results = await runBatch(deps.db, statements.map(s => ({ ...s, sql: `${s.sql} RETURNING 1 AS gone` })))
    return results.reduce((n, r) => n + r.results.length, 0)
  }
  const runner = (statements: (memberId: string) => readonly Stmt[]): PersonRunner => ({ async deletePerson(memberId) { return { ok: await gone(statements(memberId)) } } })
  return {
    chats: {
      async deletePerson(memberId) {
        const objects = await deleteCascadeObjects(deps.bucket, await chatIds(deps.db, ownedBy(memberId)))
        const rows = await gone(cascadeRowStatements(ownedBy(memberId)).map(b => b.stmt))
        return { ok: objects['files/'].length + objects['sessions/'].length + rows }
      },
    },
    chat_messages: served,
    tool_calls: served,
    chat_files: served,
    slack_posts: served,
    slack_threads: served,
    'files/': served,
    'sessions/': served,
    notices: runner(id => noticeStatements(id, false).run),
    questions: runner(id => questionStatements(id).run),
    outbox_actions: runner(id => outboxStatements(id).run),
  }
}
