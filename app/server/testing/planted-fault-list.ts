// The planted-fault check's faults: known bugs in the outbox's write path,
// each one a text change to the SQL a product statement sends. server/testing/planted-faults.ts plants one through a
// test-only mock of the D1 binding (the property files' own `db`), and scripts/planted-faults.mjs runs the outbox
// properties against each and records how many runs each property needed to catch it. The product code never sees
// this list. Pure data (no imports): the script reads it in Node, and scripts/planted-faults.test.mjs checks every
// `find` is still in the source it names, exactly `sites` times, so a refactor can't leave a fault planting nothing.
// Left out because the system can't show them (each is checked again elsewhere, so the planted bug changes nothing a
// property can see; the first local run planted each and none was caught):
//   - the claim's `send_at_ms <= ?`, single and batch: sendAction and sendBatch wait out the hold in code first;
//   - the claim's `gt.paused = 0`: sendAction stops on the object's own pause flag first, and the permit after the
//     claim sends a claim back to waiting on any Pause since;
//   - the claim's `gt.restore_hold = 0`: a restore hold also sets the gate's `do_gen` to -1 and moves its epoch, and the
//     claim checks both;
//   - the claim guard's `u.released_at_ms IS NULL`: a use is released only in the batch that moves its row out of
//     `approved`, which the claim checks;
//   - the claim guard's `<= gc.bulk_threshold`: a call over the threshold gets no grant at its request, and lowering
//     the threshold raises the ceiling's `lowered_rev`, which ends every grant made before (`skip-ceiling-lowered`);
//   - a result's `attempt = ?`: a row never goes back to `approved`, so no newer attempt exists, and the result also
//     needs the row still `sending`;
//   - the item claim's `n <= approved_upto` and `not_before_ms`: sendBatch picks only items within the approval and
//     waits out a throttle in code first;
//   - the claim's own check that a step's earlier ones are done (group/sql.ts `EARLIER_STEPS_DONE`): the write that ends a
//     step withdraws the ones behind it in its own batch, and the dispatcher tries only the first one left
//     (group/run.test.ts asks the claim itself);
//   - skipping the hold (an approval's send time set earlier than its own): an approval goes out at once, with no hold,
//     so an earlier send time changes nothing a property can see.

export interface PlantedFault {
  /** The fault's id: PLANTED_FAULT=<id>. */
  id: string
  /** The bug, in words. */
  what: string
  /** The SQL text to change: it occurs `sites` times across `files`, and nowhere else in server/ (testing/ aside). */
  find: string
  /** What it becomes (the same `?` count: the statement's parameters are unchanged). */
  replace: string
  sites: number
  files: string[]
}

export const PLANTED_FAULTS: PlantedFault[] = [
  {
    id: 'skip-ceiling-off',
    what: 'an operation the brand switched off (its ceiling disabled) still sends',
    find: 'pc.enabled = 1',
    replace: '(pc.enabled = 1 OR 1)',
    sites: 1, files: ['server/permissions/claim-guard.ts'],
  },
  {
    id: 'skip-approval-age',
    what: 'an approval over 10 minutes old is still claimed',
    find: 'send_at_ms <= ? AND ? < ',
    replace: 'send_at_ms <= ? AND 0 * ? < ',
    sites: 2, files: ['server/outbox/claim.ts', 'server/outbox/batch/send.ts'],
  },
  {
    id: 'skip-epoch',
    what: 'an approval given before a pause is claimed after it (the gate epoch unchecked)',
    find: 'AND gt.epoch = outbox_actions.approved_epoch',
    replace: 'AND (gt.epoch = outbox_actions.approved_epoch OR 1)',
    sites: 2, files: ['server/outbox/claim.ts', 'server/outbox/batch/send.ts'],
  },
  {
    id: 'skip-grant-revoked',
    what: 'skip the grant: a revoked grant still sends',
    find: 'g.revoked_at_ms IS NULL AND g.account_id',
    replace: '(g.revoked_at_ms IS NULL OR 1) AND g.account_id',
    sites: 1, files: ['server/permissions/claim-guard.ts'],
  },
  {
    id: 'skip-asker-active',
    what: 'an asker removed from the team still sends',
    find: 'am.status = \'active\'',
    replace: '(am.status = \'active\' OR 1)',
    sites: 1, files: ['server/permissions/claim-guard.ts'],
  },
  {
    id: 'skip-ceiling-lowered',
    what: 'lowering the ceiling leaves the grants made under the old limits covering calls',
    find: 'lowered_rev = lowered_rev + (',
    replace: 'lowered_rev = lowered_rev + 0 * (',
    sites: 1, files: ['server/permissions/ceiling.ts'],
  },
  {
    id: 'skip-day-cap',
    what: 'a grant\'s use is reserved past the operation\'s daily cap',
    find: '+ ? <= c.per_day_max',
    replace: '+ ? <= c.per_day_max + 1000000',
    sites: 1, files: ['server/permissions/uses.ts'],
  },
  {
    id: 'stale-answer-wins',
    what: 'an answer to a card revision the person no longer sees still wins',
    find: 'WHERE id = ? AND rev = ? AND state = \'waiting\' AND ',
    replace: 'WHERE id = ? AND (rev = ? OR 1) AND state = \'waiting\' AND ',
    sites: 5, files: ['server/outbox/store.ts', 'server/outbox/batch/answer.ts'],
  },
  {
    id: 'resend-after-crash',
    what: 'send twice after a crash: the sweep moves a stale sending action back to approved',
    find: 'UPDATE outbox_actions SET state = \'needs_check\', rev = rev + 1, updated_at_ms = ?, stamp = ?\n       WHERE state = \'sending\' AND kind = \'single\'',
    replace: 'UPDATE outbox_actions SET state = \'approved\', rev = rev + 1, updated_at_ms = ?, stamp = ?\n       WHERE state = \'sending\' AND kind = \'single\'',
    sites: 1, files: ['server/outbox/sweep.ts'],
  },
  {
    id: 'resend-item-after-crash',
    what: 'send an item twice after a crash: the sweep moves a stale sending item back to pending',
    find: 'UPDATE outbox_items SET state = \'needs_check\', updated_at_ms = ?, stamp = ?',
    replace: 'UPDATE outbox_items SET state = \'pending\', updated_at_ms = ?, stamp = ?',
    sites: 1, files: ['server/outbox/sweep.ts'],
  },
  {
    id: 'stop-leaves-rest',
    what: 'the steps of a whole fix stay queued behind one that is unclear',
    find: "gs.group_step < outbox_actions.group_step AND (gs.state = 'needs_check' OR ",
    replace: "gs.group_step < outbox_actions.group_step AND (gs.state = 'nothing' OR ",
    sites: 1, files: ['server/outbox/group/sql.ts'],
  },
  {
    id: 'stale-group-answer-wins',
    what: 'an answer to a whole fix wins though a step changed since the person saw it',
    find: 'COUNT(*) = ? AND SUM(s.rev) = ? AND',
    replace: 'COUNT(*) = ? AND (SUM(s.rev) = ? OR 1) AND',
    sites: 1, files: ['server/outbox/group/answer.ts'],
  },
]
