// A whole fix on one card, in SQL: its steps are ordinary `outbox_actions` rows that share `group_id` (step 1's own id) and
// are numbered by `group_step`. What a step's state means to the others is said once, here, and read by the claim, the
// stop, the lapses and the card, so they can't disagree. Imports nothing of the outbox: permissions/ reads it too.

/** A step's group, as its card, its answer, its send task and its notices name it: the group's id, or its own. */
export const cardIdOf = (row: { id: string; group_id: string | null }): string => row.group_id ?? row.id

/**
 * The step `a` did what was approved: it went out and its tool answered with no error of its own, or the store was already
 * the way it was going to set it (`already`: nothing was sent because nothing was left to do, and what a later step builds
 * on is there). A batch did when every one of its items did.
 */
export const stepDone = (a: string): string => {
  const already = (x: string) => `(${x}.state = 'failed' AND COALESCE(json_extract(${x}.result_json, '$.already'), 0) = 1)`
  const items = `FROM outbox_items di WHERE di.action_id = ${a}.id`
  return `(CASE WHEN ${a}.kind = 'batch'
    THEN ${a}.state IN ('sent', 'failed') AND (${a}.state = 'sent' OR EXISTS (SELECT 1 ${items}))
      AND NOT EXISTS (SELECT 1 ${items} AND di.state <> 'sent' AND NOT ${already('di')})
    ELSE (${a}.state = 'sent' AND COALESCE(json_extract(${a}.result_json, '$.toolError'), 0) = 0) OR ${already(a)} END)`
}

/** Another step of the row's group that satisfies `where` (over alias `gs`). SQL on `outbox_actions`. */
const otherStep = (where: string): string =>
  `(outbox_actions.group_id IS NOT NULL AND EXISTS (SELECT 1 FROM outbox_actions gs WHERE gs.group_id = outbox_actions.group_id AND gs.id <> outbox_actions.id AND ${where}))`

/** Every earlier step did what was approved, so this one may go. True for an action that is no step. */
export const EARLIER_STEPS_DONE = `(outbox_actions.group_id IS NULL OR outbox_actions.group_step - 1 =
  (SELECT COUNT(*) FROM outbox_actions gs WHERE gs.group_id = outbox_actions.group_id AND gs.group_step < outbox_actions.group_step AND ${stepDone('gs')}))`

/** An earlier step ended without doing what was approved, or it's unclear whether it did: this one never goes. */
export const STEP_STOPPED = otherStep(`gs.group_step < outbox_actions.group_step AND (gs.state = 'needs_check' OR gs.final_at_ms IS NOT NULL) AND NOT ${stepDone('gs')}`)

/**
 * When the row's approval age counts from: the approval, or for a step behind others the moment the one before it ended,
 * so a long step never lapses the ones queued behind it, and a group that never started still ages from its approval.
 */
export const APPROVAL_AGE_FROM = `MAX(approved_at_ms, COALESCE((SELECT MAX(gs.final_at_ms) FROM outbox_actions gs
  WHERE gs.group_id = outbox_actions.group_id AND gs.group_step < outbox_actions.group_step), 0))`

/** Another step of the group is being sent now. */
export const STEP_SENDING = otherStep("gs.state = 'sending'")

/**
 * Another step has left the queue: the group is past the point where it could wait for a new answer as a whole. What is left
 * of it is withdrawn, never sent back to wait: a card that shows part of a fix as if it were all of it asks for the wrong yes.
 */
export const HALFWAY = otherStep("gs.state NOT IN ('waiting', 'approved')")
