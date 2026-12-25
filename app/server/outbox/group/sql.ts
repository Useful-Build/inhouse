// A whole fix on one card, in SQL: its steps are ordinary `outbox_actions` rows that share `group_id` (step 1's own id) and
// are numbered by `group_step`. What a step's state means to the others is said once, here, and read by the claim, the
// stop, the lapses and the card, so they can't disagree. Imports nothing of the outbox: permissions/ reads it too.

/** A step's group, as its card, its answer, its send task and its notices name it: the group's id, or its own. */
export const cardIdOf = (row: { id: string; group_id: string | null }): string => row.group_id ?? row.id

const orders = (a: string, group: 'sent' | 'refused' | 'unclear'): string => `COALESCE(json_array_length(${a}.result_json, '$.partial.${group}'), 0)`

/**
 * Only part of `a` (an action or a batch's item) was done, and which part is known (hub-call.ts `partialJson`): part of an
 * order's hold, or some orders of a call and not the others, with none unclear. It keeps saying so once a person has seen
 * it, when its state is `sent`. words.ts `partText` says it.
 */
export const inPart = (a: string): string => `(json_extract(${a}.result_json, '$.part') IS NOT NULL
  OR (${orders(a, 'sent')} > 0 AND ${orders(a, 'refused')} > 0 AND ${orders(a, 'unclear')} = 0))`

/** Not all of `x`, a row that went out, was done: only part of an order's hold, or an order the tool refused, whatever a person said of the unclear ones. */
export const sentInPart = (x: string): string => `(${inPart(x)} OR ${orders(x, 'refused')} > 0)`

/**
 * Everything approved of `x` (a single action or a batch's item) happened: all of it went out and its tool answered with no
 * error of its own, or the store was already the way it was going to set it (`already`, and for an order's hold
 * `already_held`: nothing was sent because nothing was left to do, and what a later step builds on is there). A person's "it went out" speaks only for what was unclear: never for
 * an order the tool refused (`partial`), nor for the rest of one it did in part. Today's line counts a fix the same way
 * (today/fix-result.ts).
 */
const allOf = (x: string): string => `((${x}.state = 'sent' AND COALESCE(json_extract(${x}.result_json, '$.toolError'), 0) = 0
    AND NOT ${sentInPart(x)})
  OR (${x}.state = 'failed' AND COALESCE(json_extract(${x}.result_json, '$.already'), json_extract(${x}.result_json, '$.already_held'), 0) = 1))`

/** The step `a` did what was approved: a batch did when every one of its items did. */
export const stepDone = (a: string): string => {
  const items = `SELECT 1 FROM outbox_items di WHERE di.action_id = ${a}.id`
  return `(CASE WHEN ${a}.kind = 'batch' THEN ${a}.state IN ('sent', 'failed') AND EXISTS (${items}) AND NOT EXISTS (${items} AND NOT ${allOf('di')}) ELSE ${allOf(a)} END)`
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
