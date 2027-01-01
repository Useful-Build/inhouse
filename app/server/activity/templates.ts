// Activity's fixed lines: a literal table, one row per `ActivityTemplateId`.
// A row names its fields (counts and fixed codes) and fills its `{actor}`, `{subject}` and `{field}` slots at read time
// (render.ts) with the members table and the stored fields. No model or person text is ever a template or a stored
// field. A routine's name fills `{routine}` at read time only, from the routine the line's key names; its
// instruction never appears.
import type { FieldSpec } from './fields.ts'
import { slotsOf } from './fields.ts'

export type ActivityKind = 'read' | 'change' | 'needs' | 'problem'

export interface ActivityTemplate {
  kind: ActivityKind
  /** The producer's source: a template belongs to one. */
  source: 'routine-slot' | 'routine' | 'today-aside' | 'check-rule' | 'library' | 'supply'
  /** The line's headline. */
  text: string
  /** Why it happened. */
  why: string
  /** What came of it. */
  result: string
  /** The line's `who` when no member did it: the agent or the system. A template with `{actor}` is a person's line. */
  who: string
  /** Declared fields, all required. `routine` is a system routine's id, `code` a gap or failure code. */
  fields: FieldSpec
}

export const ACTIVITY_TEMPLATES = {
  // A team routine's run reads "Ran a routine" (its trace opens the steps); the closes `lost`,
  // `missed` and `refused` and a failure are problem lines keyed `slot_key|lost`, `slot_key|missed`, `slot_key|refused`, `slot_key`.
  routine_ran: {
    kind: 'read', source: 'routine-slot',
    text: 'Ran {routine}', why: 'Its time came', result: 'It finished', who: 'Your Inhouse agent',
    fields: {},
  },
  routine_missed: {
    kind: 'problem', source: 'routine-slot',
    text: '{routine} missed its time', why: 'The agent was busy or unavailable at its time', result: 'It didn\'t run', who: 'Your Inhouse agent',
    fields: {},
  },
  routine_lost: {
    kind: 'problem', source: 'routine-slot',
    text: '{routine} stopped before it finished', why: 'No end came in time', result: 'Its result was not saved', who: 'Your Inhouse agent',
    fields: {},
  },
  routine_refused: {
    kind: 'problem', source: 'routine-slot',
    text: "{routine} couldn't start", why: 'The agent was paused, at its spending limit or hit an error', result: "It didn't run", who: 'Your Inhouse agent',
    fields: {},
  },
  routine_failed: {
    kind: 'problem', source: 'routine-slot',
    text: '{routine} failed', why: 'It stopped with {code}', result: 'Nothing was saved', who: 'Your Inhouse agent',
    fields: { code: 'code' },
  },
  // The system routine's name is ours, so "Ran the store check" is fine. The check has been renamed;
  // the template id stays.
  morning_check_ran: {
    kind: 'read', source: 'routine-slot',
    text: 'Ran the store check and found {items:thing}', why: 'Its time came', result: 'Found {items}', who: 'Your Inhouse agent',
    fields: { items: 'number' },
  },
  routine_made: {
    kind: 'change', source: 'routine',
    text: '{actor} set up {routine}', why: '{actor} asked for it', result: 'It runs on its schedule', who: '{actor}',
    fields: {},
  },
  routine_changed: {
    kind: 'change', source: 'routine',
    text: '{actor} changed {routine}', why: '{actor} asked for it', result: 'The new settings apply from its next run', who: '{actor}',
    fields: {},
  },
  routine_deleted: {
    kind: 'change', source: 'routine',
    text: '{actor} deleted {routine}', why: '{actor} asked for it', result: 'It won\'t run again', who: '{actor}',
    fields: {},
  },
  // Route 56: a deleted routine brought back.
  routine_restored: {
    kind: 'change', source: 'routine',
    text: '{actor} brought back {routine}', why: '{actor} undid the delete', result: 'It runs on its schedule again', who: '{actor}',
    fields: {},
  },
  // Route 194: a deleted routine removed for good.
  routine_purged: {
    kind: 'change', source: 'routine',
    text: '{actor} removed {routine} for good', why: '{actor} asked for it', result: 'It can\'t be restored', who: '{actor}',
    fields: {},
  },
  // "<person> snoozed the late orders card on Today", the person as `actorId`, the card's id as `item` (read as the
  // card's kind in fixed words, never its text, which later checks and saved facts rewrite).
  today_snoozed: {
    kind: 'change', source: 'today-aside',
    text: '{actor} snoozed {item} on Today', why: '{actor} chose to', result: 'It leaves Today\'s list', who: '{actor}',
    fields: { item: 'item' },
  },
  // "<person> dismissed the late orders card on Today", the person as `actorId`, the card's id as `item` (read as the
  // card's kind in fixed words, never its text, which later checks and saved facts rewrite).
  today_dismissed: {
    kind: 'change', source: 'today-aside',
    text: '{actor} dismissed {item} on Today', why: '{actor} chose to', result: 'It leaves Today\'s list', who: '{actor}',
    fields: { item: 'item' },
  },
  // Lines written before `today_snoozed` and `today_dismissed`: no card id was stored with them.
  today_set_aside: {
    kind: 'change', source: 'today-aside',
    text: '{actor} set aside an item on Today', why: '{actor} chose to', result: 'It leaves Today\'s list', who: '{actor}',
    fields: {},
  },
  // "<person> marked an item on Today done", the person as `actorId`: Done on a card, its own line beside a set-aside.
  today_done: {
    kind: 'change', source: 'today-aside',
    text: '{actor} marked an item on Today done', why: '{actor} handled it', result: 'It leaves Today\'s list for good', who: '{actor}',
    fields: {},
  },
  // A rule for the store check made or removed, the person as `actorId`. The rule's own words never go in a line.
  check_rule_added: {
    kind: 'change', source: 'check-rule',
    text: '{actor} added a rule to the store check', why: '{actor} said why a card isn\'t a problem', result: 'The next check follows it', who: '{actor}',
    fields: {},
  },
  check_rule_removed: {
    kind: 'change', source: 'check-rule',
    text: '{actor} removed a rule from the store check', why: '{actor} chose to', result: 'The next check no longer follows it', who: '{actor}',
    fields: {},
  },
  // The uploader as `actorId`.
  library_uploaded: {
    kind: 'change', source: 'library',
    text: '{actor} added {files:file} to the Library', why: '{actor} uploaded them', result: 'The agent can use them', who: '{actor}',
    fields: { files: 'number' },
  },
  library_deleted: {
    kind: 'change', source: 'library',
    text: '{actor} deleted a file from the Library', why: '{actor} asked for it', result: 'The agent can\'t use it any more', who: '{actor}',
    fields: {},
  },
  library_restored: {
    kind: 'change', source: 'library',
    text: '{actor} brought a file back to the Library', why: '{actor} restored it', result: 'The agent can use it again', who: '{actor}',
    fields: {},
  },
  // What a person told the agent about buying products (supply_save), the person as `actorId`.
  supply_saved: {
    kind: 'change', source: 'supply',
    text: '{actor} saved supply facts for {items:product}', why: '{actor} told the agent', result: 'The reorder plan uses them', who: '{actor}',
    fields: { items: 'number' },
  },
  // An order that no longer counts as on its way (purchase_order_close), the person as `actorId`.
  purchase_order_closed: {
    kind: 'change', source: 'supply',
    text: '{actor} closed purchase order PO-{number}', why: '{actor} told the agent', result: 'Its units no longer count as on their way', who: '{actor}',
    fields: { number: 'number' },
  },
} as const satisfies Record<string, ActivityTemplate>

export type ActivityTemplateId = keyof typeof ACTIVITY_TEMPLATES

/**
 * A `routine_changed` line whose write only switched the routine off or on, which the end of its key says. Not
 * templates of their own: a release from before these words still reads the row.
 */
export const ROUTINE_SWITCHED: Readonly<Record<'paused' | 'resumed', Pick<ActivityTemplate, 'text' | 'why' | 'result'>>> = {
  paused: { text: '{actor} paused {routine}', why: '{actor} chose to', result: "It won't run until someone resumes it" },
  resumed: { text: '{actor} resumed {routine}', why: '{actor} chose to', result: 'It runs on its schedule again' },
}

export const isActivityTemplate = (id: string): id is ActivityTemplateId => Object.hasOwn(ACTIVITY_TEMPLATES, id)

/** Which member slots a template uses, from its texts. */
export function memberSlots(t: ActivityTemplate): { actor: boolean; subject: boolean } {
  const slots = new Set([t.text, t.why, t.result, t.who].flatMap(slotsOf))
  return { actor: slots.has('actor'), subject: slots.has('subject') }
}
