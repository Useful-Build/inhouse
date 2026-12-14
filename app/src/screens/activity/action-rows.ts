// Activity's action rows: which actions it lists, their line, and what each offers about the permission behind it.
// ActionRows.tsx reads and draws them.
import type { ActionCard, Permission } from '../../agent/types'
import { kickerOf, outcomeOf } from '../chat/ask-card'
import type { Whose } from '../chat/ask-card'
import { cardTitle } from '../chat/item-detail'

/** The most rows the page lists: the newest. The audit log keeps every one. */
export const ACTION_ROWS_MAX = 20

/**
 * Where a call stands when nothing went out and no one refused or took it back. Only these may hide a read: its name
 * is the untrusted server's own (it can start with get and still archive), so a call that ran, failed, was refused or
 * was taken back stays listed. A state not named here is listed.
 */
const NO_EFFECT: ReadonlySet<ActionCard['state']> = new Set(['waiting', 'approved', 'expired'])

/**
 * The actions Activity lists: the newest, leaving out a connected tool's call whose name says it only reads while
 * nothing came of it (Activity is what the agent changed; a read stays in its chat's steps). The cap counts only the
 * rows it lists.
 */
export const activityActions = (cards: readonly ActionCard[]): ActionCard[] =>
  cards.filter(c => !(c.plain?.reads === true && NO_EFFECT.has(c.state))).slice(0, ACTION_ROWS_MAX)

/**
 * The permission a row offers to stop: the one its action ran under (the card's `permissionId`, set only for a viewer who
 * may remove it), while it still stands and this viewer may remove it. None for an action a person answered (never
 * a guess by tool account, which named a permission that didn't cover the action).
 */
export function stopAllowing(card: ActionCard, permissions: readonly Permission[]): Permission | null {
  if (!card.permissionId) return null
  return permissions.find(p => p.id === card.permissionId && p.can.remove) ?? null
}

/**
 * The row's one line: what it did in plain words, then where it got to. A connected tool's call says it in plain words
 * (`plain`), never the tool's id, which its card's title and its sent result both carry. A built-in write names an order
 * as its card does (`cardTitle`: the shop's "#1311", not Shopify's id).
 */
export function actionLine(card: ActionCard, whose: Whose = null): string {
  const c = card.plain
    ? { ...card, title: card.plain.title, result: card.plain.result ?? (card.state === 'sent' ? 'Sent.' : card.result) }
    : { ...card, title: cardTitle(card) }
  return `${c.title}. ${outcomeOf(c, whose) ?? kickerOf(c, whose)}`
}
