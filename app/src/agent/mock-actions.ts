// The demo's agent actions and permissions: what the real agent's cards and its Always allowed list look like, on the invented
// data in sample-data/actions.json. A 450-change batch in a chat of the signed-in admin's, a 12-item restock past their Add
// stock permission (a table with its total), a teammate's refund that only an admin may approve (an admins card), two ask cards
// (Allow once, Always allow, No; one nudged to Always allow), a card that needs a check, a teammate's card the admin can only
// watch (Waiting on your team), an image to generate with its quoted price (Approve or No only), and one that went out yesterday under a permission. They show in the Normal scenario (the demo
// has no stages, as the product); in the other scenarios the lists are empty and every answer is refused (not found). Answers
// follow the outbox's rules as the screens see them: the rev an answer was read at, a batch's `upTo` and totals as the card
// showed them, Always allow granting the operation's permission (its default limits), the send at once on an approval (no hold,
// no Undo), and no approval while paused. It also covers the agent's questions (Approvals' "Needs your answer", an answer
// closes one and the agent's next line joins its chat), the follow-up the agent adds to a chat once a card it asked is settled
// (the late answer), a batch that partly went out (its failed items in the full list), a draft order and a stock reduction that
// went out, a stock reduction that failed, a card asking again after its permission was removed, the Inhouse ceiling's seven
// rows (an admin edits them, as the product serves it), the alerts channel's standing permission (an admin's mark gives it),
// and the "View as" switch: a Member sees only their own cards, and an admins card of theirs waits for an admin until they
// withdraw it. Kept across a reload (`inhouse.demo.actions.v1`, `snapshot` and `restore`) and cleared by Reset demo.
import routinesRaw from '@sample/routines.json'
import { routineIdOf } from './data'
import { routineRunOf } from './mock-routine-run'
import type { MessagePart } from '../../shared/contract/chat'
import { AgentError, type ActionCard, type ActionChoice, type ActionFilter, type ActionItem, type ActionItemsPage, type ActionResolution, type AnswerCovers, type CeilingList, type CeilingRow, type CeilingValues, type Permission, type Question, type StoredMessage, type UpdateCeilingInput } from './types'
import { CONFLICT, FORBIDDEN, INVALID, NOT_FOUND, REASON, TOTALS_CHANGED } from '../../shared/contract/error-codes'
import { NEEDS_CHECK } from '../../shared/contract/action-states'
import { cleanOwnWords, inOwnWords, replyBody, storedAnswers, type QuestionReply } from '../../shared/question-answers'
import { plainToolCall } from '../../shared/plain-tool-call'
import { isAlone } from '../../shared/alone'
import { demoAt } from './demo-clock'
import { chatQuestionReply, isChatAsked, pendingQuestion } from './mock-chat-question'
import { isSnapshot } from './mock-actions-snapshot'
import { raw, takesAlways } from './mock-actions-raw'
import { itemsOf, orderDetail, type Item } from './mock-actions-items'
import type { RawBatch, ToolKey, RawOperation, RawSingle, RawCeiling } from './mock-actions-raw'
import { spendRow } from './mock-spend'
import { orderMade, orderRow, type ProposedOrder } from './mock-order'
import { batchGoing, batchItemsBack, batchStopped } from './mock-batch-run'
import { answeredGroup, groupCard, runGroup, type Group } from './mock-group'
import { instantOf as instant } from '../lib/format'

/**
 * Items per page of the full list, and the lines a batch card carries (shared/contract/actions.ts's ACTION_ITEMS_PAGE
 * and BATCH_FIRST_LINES, written out here: that module brings zod, which the demo's bundle can't carry;
 * mock-actions.test.ts holds them equal).
 */
export const ITEMS_PAGE = 100
export const FIRST_LINES = 10
/** An id the demo makes for something that happens (a follow-up's turn and run): its sample id's tail under this page load's session, so what a saved chat state holds by id (a hidden message, a rating) never meets a new one. */
const scoped = (session: string, id: string): string => `${id.slice(0, 2)}${session.padEnd(12, '0').slice(0, 12)}${id.slice(-9).padStart(10, '0')}`
/** How long after a card settles (or a question is answered) the agent picks its chat up again. */
const RESUME_AFTER_MS = 3_000
/** The card a routine's run asks (`routineAsk`): one id, as the sample cards' are. */
export const ROUTINE_ASK_ID = 'ac_demoRoutineAsk0000000'
const NONE: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const ASK_CAN: ActionCard['can'] = { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }
const TOOL = { accountId: `shopify:${raw.shop}`, label: raw.tool }
/** The refund as its asker, a member, sees it (the "View as" switch): the card is theirs, so only they can take it back. */
const MEMBER_REFUND = 'ac_demoSamRefund000000000'
/** Whom an admins card waits for, as the server says it (server/outbox/words.ts `WAITING_FOR_ADMIN`). */
const WAITING_FOR_ADMIN = 'an admin'
/** The brand's own grant, held by no one member: what an admin's alerts mark gives. */
const BRAND = 'brand'
const POST = 'slack.channel.post'
/** The sample routine that is the demo's store check. */
const CHECK_ROUTINE = 'Morning check'

export interface MockActionsHost {
  /** Now on the demo clock, epoch ms. */
  now(): number
  /** Whether the scenario shows the demo's actions. */
  shown(): boolean
  /** Whether the brand has this tool: a brand with no Slack (the demo's brand override) has no Slack card or permission. */
  hasTool(tool: ToolKey): boolean
  /** The Slack channels the brand lists now (Settings > Slack notices, mock-notify.ts), by name. */
  listedChannels(): readonly string[]
  /** The signed-in person's member id and name, and a member id for a sample person. */
  meId: string
  meName(): string
  memberId(sampleId: string): string
  /** What the signed-in person is now (the demo's "View as"): an admin sees everyone's cards, a member only their own. */
  role(): 'admin' | 'member'
  /** Unique per page load (mock.ts `SESSION`, 12 characters): the ids the demo makes never repeat across reloads or a Reset demo. */
  session: string
  /** Whether the agent is paused: no approval is taken then (the outbox's gate). */
  paused(): boolean
  /** The connected tools an Admin let members use the changes of now (`t:mcp_member_approve`, a set; empty for none). */
  membersApprove(): readonly string[]
  /** A card changed by itself (a Pause sent it back): the `action.updated` the real client hears. */
  changed(u: { actionId: string; rev: number }): void
  /** A card in its hold was sent back by a Pause: the approver's bell notice ("Approval sent back"). */
  sentBack(u: { actionId: string; rev: number; atMs: number }): void
  /** A card settled or a question answered: the approvals notice the product sends, so an open chat reads its thread again. */
  followedUp(): void
  /** A question the agent asked in chat `chatId` was answered: the turn the server resumes there, its answer `reply`. */
  resumed(chatId: string, reply: string): void
  /** A waiting card the mark stopped covering went to the admins: their bell notice, "Approval waiting". */
  handedOver(u: { actionId: string; rev: number; atMs: number }): void
}

/**
 * A card, its items, when its hold ends, and what it offers while it waits (so a Pause gives its buttons back). `operation`:
 * a single card's, so Always allow knows what to grant.
 */
interface Row {
  /** A card of a fix's task: every change there asks, and its next version comes from the fix (mock-fixes.ts). */
  fix?: true
  /** A whole fix's steps, when this card asks for all of them. */
  group?: Group<Item>
  /** The card this one is a new version of, after a change was asked for. */
  again?: string
  card: ActionCard; sendAtMs: number | null; items: Item[]; waitingCan: ActionCard['can']; operation?: string
  /** Where its Always allow's permission applies, when not its operation's whole scope (one exact tag set). */
  where?: string
  /** What makes it like another waiting card, as the server says it (server/outbox/like.ts): said only while this person can answer it. */
  like?: NonNullable<ActionCard['like']>
  /** When the card became final (it went out, or was said no to): the agent picks the chat up again just after (the late answer). */
  finalAtMs?: number
  /** The routine whose run asked this card: its Always allow is a grant for that routine only. */
  routine?: { id: string; name: string }
  /** A card only one of the two views has: the admin's view of a teammate's refund, the member's own (the same card, asked by them). */
  only?: 'admin' | 'member'
  /**
   * The mark was written since this card was made, so it no longer covers it whatever it
   * names now (the server pins the mark's revision on the card).
   */
  markMoved?: true
}

const sum = (items: Item[], k: 'records' | 'units') => items.reduce((n, i) => n + i[k], 0)
const visible = ({ records: _r, units: _u, ...item }: Item): ActionItem => item

function batchRow(h: MockActionsHost, b: RawBatch): Row {
  const { items, heads } = itemsOf(b)
  const settled = b.settled
  const first = items.slice(0, FIRST_LINES)
  const firstLines = first.map(i => i.line)
  const can = { ...NONE, approve: true, deny: true }
  // One that already went out in part: each item went out or didn't, and the card says how many did, in the server's words.
  const failed = new Set(settled?.failed ?? [])
  const done = settled ? items.map(i => (failed.has(i.n) ? { ...i, state: 'failed' as const, result: raw.resolved.failed } : { ...i, state: 'sent' as const, result: raw.resolved.sent })) : items
  return {
    sendAtMs: null, items: done, waitingCan: can,
    card: {
      id: b.id, rev: settled ? 3 : 1, kind: 'exact', state: settled ? 'sent' : 'waiting', title: b.title, lines: firstLines, tool: TOOL, records: sum(items, 'records'),
      reachesCustomer: false, reversible: true, guardrail: b.guardrail, chatId: b.chatId, askedBy: h.meId, askedAt: demoAt(b.askedAt),
      serverNow: demoAt(b.askedAt), can: settled ? NONE : can, nudgeAlways: false, approverKind: 'person',
      ...(settled ? { result: `${raw.resolved.sent} ${items.length - failed.size} of ${items.length} went out` } : {}),
      batch: {
        itemCount: items.length, firstLines, firstRows: first.map(i => i.row), ...(heads ? { heads } : {}),
        ...(first.some(i => i.detail) ? { firstDetails: first.map(i => i.detail ?? null) } : {}),
        totals: { records: sum(items, 'records'), units: sum(items, 'units'), unitsLabel: b.unitsLabel }, ...(failed.size > 0 ? { failedCount: failed.size } : {}),
      },
    },
  }
}

/** The refund an admin sees (a teammate's, theirs to answer), or, as a member, the same refund asked by them: it waits for an admin. */
function refundRow(h: MockActionsHost, view: 'admin' | 'member'): Row {
  const r = raw.refund
  const mine = view === 'member'
  const can = mine ? { ...NONE, withdraw: true } : { ...NONE, approve: true, deny: true }
  return {
    sendAtMs: null, items: [], waitingCan: can, only: view,
    card: {
      id: mine ? MEMBER_REFUND : r.id, rev: 1, kind: 'exact', state: 'waiting', title: r.title, lines: r.lines, tool: TOOL, records: 1, reachesCustomer: true,
      reversible: false, guardrail: 'money', chatId: null, askedBy: mine ? h.meId : h.memberId(r.askedBy), askedAt: demoAt(r.askedAt), serverNow: demoAt(r.askedAt),
      can, nudgeAlways: false, approverKind: 'admins', ...(mine ? { waitingFor: WAITING_FOR_ADMIN } : {}),
      detail: { rows: [...orderDetail(r.order, r.customer, r.amount).rows, ...r.items] },
    },
  }
}

/**
 * The unreviewed write the signed-in person asked in their chat: an admins card, exact, `unreviewed`, one call, never
 * grantable. As an Admin they approve it; "View as" a Member they see it wait for an admin and may withdraw it (its twin, as the refund's).
 * The Member's twin was asked while Larkdesk was marked "members can approve" (the demo starts so), so it is theirs
 * to approve; once the mark stops covering it, it is the admins' for good, as the server hands it over (`memberApproves`, a
 * new rev, so a reload keeps it).
 */
function closeTicketRow(h: MockActionsHost, view: 'admin' | 'member'): Row {
  const c = raw.closeTicket, mine = view === 'member'
  const can = { ...NONE, approve: true, deny: true }
  return {
    sendAtMs: null, items: [], waitingCan: can, only: view,
    card: {
      id: mine ? c.memberId : c.adminId, rev: 1, kind: 'exact', state: 'waiting', title: c.title, lines: c.lines, tool: c.connection, records: 1, reachesCustomer: false,
      reversible: false, guardrail: 'unreviewed', chatId: c.chatId, askedBy: h.meId, askedAt: demoAt(c.askedAt), serverNow: demoAt(c.askedAt),
      can, nudgeAlways: false, approverKind: mine ? 'person' : 'admins', plain: plainToolCall(c.tool, { slug: c.connection.accountId.slice(4), label: c.connection.label }),
    },
  }
}

function operationOf(key: string): RawOperation {
  const op = Object.hasOwn(raw.operations, key) ? raw.operations[key] : undefined
  if (!op) throw new Error(`Sample data: actions.json names an unknown operation "${key}".`)
  return op
}

function singleRow(h: MockActionsHost, s: RawSingle): Row {
  const op = operationOf(s.operation)
  const mine = s.askedBy === undefined, hides = s.exact === true && op.reversible !== false
  // Only the asker answers their own ask: an admin sees a teammate's with no buttons, under Waiting on your team. An always
  // exact operation (it can't be undone, or every shopper sees it: `hides`) offers Approve and No, never Always allow.
  const waitingCan = mine ? (s.exact ? { ...NONE, approve: true, deny: true } : ASK_CAN) : NONE
  const can = s.state === 'waiting' ? waitingCan : s.state === NEEDS_CHECK && mine ? { ...NONE, resolve: true } : NONE
  if (s.state !== 'waiting' && (s.result === undefined || s.lapsed)) throw new Error(`Sample data: the card "${s.title}" has settled but ${s.lapsed ? 'asks again' : 'says no result'}.`)
  return {
    sendAtMs: null, items: [], waitingCan, operation: s.operation, ...(s.where ? { where: s.where } : {}), ...(s.like ? { like: { ...s.like, key: JSON.stringify([s.operation, s.like.what]) } } : {}),
    card: {
      id: s.id, rev: 1, kind: s.exact ? 'exact' : 'ask', state: s.state, title: s.title, lines: s.lines, tool: raw.tools[op.tool], records: 1, reachesCustomer: hides && !op.customerNotTold,
      ...(s.exact ? { guardrail: hides ? 'customer' as const : 'destructive' as const } : {}), reversible: op.reversible ?? true, chatId: s.chatId, askedBy: mine ? h.meId : h.memberId(s.askedBy!), askedAt: demoAt(s.askedAt),
      serverNow: demoAt(s.askedAt), can, nudgeAlways: !!s.nudge, approverKind: 'person', ...(s.always && !s.exact ? { alwaysCovers: s.always } : {}),
      ...(s.result !== undefined ? { result: s.result } : {}), ...(s.lapsed ? { lapsed: raw.lapsed[s.lapsed] } : {}), ...(s.permission ? { permissionId: s.permission } : {}), ...(s.routineRun ? { routineRun: routineRunOf(s.routineRun) } : {}),
      ...(s.order ? { detail: orderDetail(s.order.number, s.order.customer, s.order.amount) } : s.details ? { detail: { rows: s.details } } : {}),
    },
  }
}

/** A permission as `permissions()` lists it: the operation's words and its limits under the ceiling. */
interface Grant { id: string; rev: number; operation: string; holder: string; grantedBy: string; grantedAt: number; scope?: string; routine?: { id: string; name: string } }
/** The routine a seeded routine grant names: one of the sample routines, else the sample data is wrong and it fails loud. */
function routineOf(name: string): { id: string; name: string } {
  if (!routinesRaw.routines.some(r => r.name === name)) throw new Error(`Sample data: a permission names the routine "${name}", which isn't one.`)
  return { id: routineIdOf(name), name }
}
/** Where a grant applies: its own scope (the alerts channel's), else its operation's. */
const scopeOf = (g: Grant): string => g.scope ?? operationOf(g.operation).scope
/** An operation's default grant: one no grant covers (always exact) has none, and a permission naming it is a bug, so it fails loud. */
function grantOf(operation: string): { perDay: number; unitsMax: number } {
  const { perDay, unitsMax } = operationOf(operation)
  if (perDay === null || unitsMax === null) throw new Error(`Sample data: "${operation}" has no grant, so no permission can name it.`)
  return { perDay, unitsMax }
}
/** The most a grant lets through in a day: the grant's own count under the ceiling an Admin set (`ceiling`, the operation's now). */
const effectivePerDay = (operation: string, ceiling: { perDay: number }): number => Math.min(grantOf(operation).perDay, ceiling.perDay)
function permissionOf(g: Grant, admin: boolean, ceiling: { perDay: number; unitsMax: number }): Permission {
  const op = operationOf(g.operation)
  // The brand's routine grant is the morning summary's: one post a day.
  const perDay = g.holder === BRAND && g.routine ? 1 : grantOf(g.operation).perDay
  return {
    id: g.id, rev: g.rev, holder: g.holder === BRAND ? { kind: 'brand' } : { kind: 'member', memberId: g.holder }, operation: g.operation, title: op.title, tool: raw.tools[op.tool],
    scope: scopeOf(g), perDay,
    limits: { perDay, unitsMax: Math.min(grantOf(g.operation).unitsMax, ceiling.unitsMax), unitsLabel: op.unitsLabel, effectivePerDay: Math.min(perDay, ceiling.perDay) },
    grantedBy: g.grantedBy, grantedAt: instant(g.grantedAt), ...(g.routine ? { routine: g.routine } : {}),
    // An admin may remove anyone's, a member only their own, and the brand's is an admin's to remove.
    can: { remove: admin || g.holder !== BRAND },
  }
}

/** What a reload keeps of the demo's actions (`snapshot`). */
/** One operation's limits as an Admin saved them (on its tool's page): the values, the new revision, who and when. */
export type CeilingEdit = CeilingValues & { always?: boolean; rev: number; by: string; atMs: number }
export interface ActionsSnapshot { v: 1; rows: { card: ActionCard; sendAtMs: number | null; finalAtMs?: number; markMoved?: true; again?: string }[]; grants: Grant[]; granted: number; questions: Question[]; ceiling?: Record<string, CeilingEdit> }
/** A question as the agent holds it: what it asked, the answer once there is one, and its next lines (RawQuestion). */ interface QRow { q: Question; next?: Record<string, string>; nextInOwnWords?: string }

/** What a fix proposes: a card's sample words, without what it gets as it is made. */
export type ProposedSingle = Pick<RawSingle, 'operation' | 'title' | 'lines' | 'details' | 'order' | 'exact'>
export type ProposedBatch = Omit<Extract<RawBatch, { kind: 'tags' }>, 'id' | 'chatId' | 'askedAt' | 'settled'>
/** An id the demo makes for a card (the contract's `ac_` and 22 characters). */
const madeId = (kind: string, n: number) => `ac_${kind}${String(n).padStart(22 - kind.length, '0')}`

export class MockActions {
  private rows: Row[]
  private grants: Grant[]
  private asked: QRow[]
  /** The limits an Admin changed, by operation; an operation not here has the sample's values at revision 1. */
  private ceilingEdits = new Map<string, CeilingEdit>()
  /** How many permissions Always allow has made, for their ids. */
  private granted = 0
  /** How many cards were made here, for their ids. */
  private made = 0
  private h: MockActionsHost
  constructor(h: MockActionsHost) { this.h = h; this.rows = this.fresh(); this.grants = this.freshGrants(); this.asked = this.freshQuestions() }

  private fresh(): Row[] {
    return [...raw.batches.map(b => batchRow(this.h, b)), refundRow(this.h, 'admin'), refundRow(this.h, 'member'), closeTicketRow(this.h, 'admin'), closeTicketRow(this.h, 'member'), spendRow(this.h.meId), ...raw.singles.map(s => singleRow(this.h, s))]
  }
  /** The questions asked of this person, open: each lives 7 days (the server's expiry). */
  private freshQuestions(): QRow[] {
    return raw.questions.map(r => ({
      next: r.next, nextInOwnWords: r.nextInOwnWords,
      q: {
        id: r.id, state: 'open', question: r.question, options: r.options, chatId: r.chatId, askedAt: demoAt(r.askedAt),
        expiresAt: instant(demoAt(r.askedAt).ms + 7 * 86_400_000), answer: null, answeredBy: null, answeredAt: null,
      },
    }))
  }
  private freshGrants(): Grant[] {
    return raw.permissions.map(p => ({
      id: p.id, rev: 1, operation: p.operation, holder: this.h.memberId(p.holder), grantedBy: this.h.memberId(p.grantedBy), grantedAt: demoAt(p.grantedAt).ms,
      ...(p.scope ? { scope: p.scope } : {}), ...(p.routine ? { routine: routineOf(p.routine) } : {}),
    }))
  }
  /**
   * A Run now of a team routine that posts to a channel asks its write as a card with "Always allow for
   * this routine" (a grant for that routine only). One waiting card at a time per routine. Where the demo shows no actions, none.
   */
  routineAsk(routine: { id: string; name: string }) {
    if (!this.h.shown() || routine.name !== raw.routineAsk.routine) return
    // The product never asks what a standing permission covers: the seeded one (Sam, posting to #ops-alerts for this routine) is that.
    if (this.grants.some(g => g.routine?.id === routine.id && g.operation === POST && g.holder === this.h.meId && scopeOf(g) === operationOf(POST).scope)) return
    const id = ROUTINE_ASK_ID
    const old = this.rows.find(r => r.card.id === id)
    if (old && old.card.state === 'waiting') return
    const op = operationOf(POST), at = instant(this.h.now())
    const row: Row = {
      sendAtMs: null, items: [], waitingCan: ASK_CAN, operation: POST, routine,
      card: {
        id, rev: old ? old.card.rev + 1 : 1, kind: 'ask', state: 'waiting', title: 'Post to #ops-alerts in Slack', lines: [raw.routineAsk.line], tool: raw.tools[op.tool], records: 1,
        reachesCustomer: false, reversible: op.reversible ?? true, chatId: null, askedBy: this.h.meId, askedAt: at, serverNow: at,
        can: ASK_CAN, nudgeAlways: false, approverKind: 'person', alwaysForRoutine: true, alwaysCovers: raw.routineAsk.always,
        routineRun: { routineId: routine.id, routineName: routine.name, runAt: at },
      },
    }
    this.rows = [...this.rows.filter(r => r.card.id !== id), row]
    this.h.changed({ actionId: id, rev: row.card.rev })
  }
  /** What a fix proposes, asked in its task now: one change as its own card, several as the steps of one. Every change in a fix asks, so none offers Always allow. `stopAt`: the step that ends it. */
  propose(chatId: string, changes: readonly (ProposedSingle | ProposedBatch | ProposedOrder)[], stopAt?: number): string {
    const each = changes.map((c): Row => {
      // The row builders read a sample time; the card's own is now.
      const own = { id: madeId(`fix${this.h.session}`, ++this.made), chatId, askedAt: raw.ceilingSetAt }
      const row = 'supplier' in c ? orderRow(c, { id: own.id, chatId, askedBy: this.h.meId, atMs: this.h.now() }) : 'operation' in c ? singleRow(this.h, { ...c, ...own, state: 'waiting' }) : batchRow(this.h, { ...c, ...own })
      const can = { ...row.waitingCan, alwaysAllow: false }
      return { ...row, fix: true, waitingCan: can, card: { ...row.card, can, askedAt: instant(this.h.now()) } }
    })
    const can = { ...NONE, approve: true, deny: true }, group: Group<Item> = { steps: each.map(r => ({ card: r.card, items: r.items })), ...(stopAt ? { stopAt } : {}) }
    const row: Row = each.length === 1 ? each[0]! : { fix: true, group, sendAtMs: null, items: [], waitingCan: can, card: groupCard(group, can) }
    this.rows = [...this.rows, row]
    this.h.followedUp()
    return row.card.id
  }
  /** The new version of a card sent back for a change: the same card, asked again now, saying the change it was drafted with. */
  private redraft(row: Row, note: string, id: string): Row {
    const { changeNote: _n, ...card } = row.card
    const first = this.fresh().find(r => r.card.id === row.card.id) ?? row
    return {
      // Drafted with a change of its own, so it's like no other card.
      ...first, like: undefined, again: row.card.id, sendAtMs: null, items: first.items.map(i => ({ ...i, state: 'pending' as const })),
      card: { ...card, id, rev: 1, state: 'waiting', can: row.waitingCan, askedAt: instant(this.h.now()), says: raw.late.changed.card.replace('{note}', () => note), ...(first.card.batch ? { batch: first.card.batch } : {}) },
    }
  }
  /** The outbox's words for why an approval went back to waiting (a Pause, a removed permission, a channel that left the list). */
  lapseText(why: 'paused' | 'channel'): string { return why === 'paused' ? raw.lapsed.paused : raw.lapsed.channel_not_listed }
  /**
   * What a reload keeps, as the rest of the demo's state is kept (the saved state, the ended jobs): every card an answer moved,
   * the permissions standing, the questions' answers. The brand's own permission (an alerts mark) isn't kept: the channel list
   * it belongs to starts again with a reload (mock-notify.ts), so it would stand for a mark nobody sees.
   */
  snapshot(): ActionsSnapshot {
    const first = new Map(this.fresh().map(r => [r.card.id, r.card.rev]))
    return {
      v: 1,
      rows: this.rows.map(r => this.settled(r)).filter(r => r.card.rev !== first.get(r.card.id))
        .filter(r => !r.fix).map(r => ({ card: r.card, sendAtMs: r.sendAtMs, ...(r.again !== undefined ? { again: r.again } : {}), ...(r.finalAtMs !== undefined ? { finalAtMs: r.finalAtMs } : {}), ...(r.markMoved ? { markMoved: true as const } : {}) })),
      grants: this.grants.filter(g => g.holder !== BRAND), granted: this.granted,
      questions: this.asked.filter(r => r.q.state !== 'open' || isChatAsked(r.q)).map(r => r.q), // a chat's own, open too: its card is in a saved chat
      ...(this.ceilingEdits.size > 0 ? { ceiling: Object.fromEntries(this.ceilingEdits) } : {}),
    }
  }
  /** Takes a saved snapshot back; an entry that names no card, or a card state the demo doesn't have, is left as the sample has it. */
  restore(snap: unknown) {
    if (!isSnapshot(snap, raw)) return
    for (const saved of snap.rows) {
      let row = this.rows.find(r => r.card.id === saved.card.id)
      // A new version made after a change was asked for: its card comes after the one it stands for, which is back by now.
      const of = row === undefined && saved.again !== undefined ? this.rows.find(r => r.card.id === saved.again) : undefined
      if (of) this.rows.push(row = this.redraft(of, '', saved.card.id))
      if (!row) continue
      row.card = saved.card
      row.sendAtMs = saved.sendAtMs
      if (saved.finalAtMs !== undefined) row.finalAtMs = saved.finalAtMs
      if (saved.markMoved === true) row.markMoved = true
      // A batch's items follow its card (the seeded partial one keeps its own).
      if (row.card.batch && !raw.batches.some(b => b.id === row.card.id && b.settled)) row.items = batchItemsBack(row.card, row.items, raw.resolved.sent)
    }
    this.grants = snap.grants.slice()
    this.granted = snap.granted
    for (const q of snap.questions) { const row = this.asked.find(r => r.q.id === q.id); if (row) row.q = q; else if (isChatAsked(q)) this.asked.push({ q }) }
    this.ceilingEdits = new Map(Object.entries(snap.ceiling ?? {}))
  }
  /** Reset demo: every card waits again, and only the seeded permissions stand. */
  reset() { this.rows = this.fresh(); this.grants = this.freshGrants(); this.asked = this.freshQuestions(); this.granted = 0; this.ceilingEdits.clear() }

  /** The row, sent once its hold has passed on the demo clock (a long bulk change pass by pass, unless `whole`), told as `action.updated` tells it. */
  private settled(row: Row, whole = false): Row {
    if (row.card.id === raw.closeTicket.memberId && this.memberApproves(row)) return row
    if (row.group) return this.ran(row, row.group)
    if ((row.card.state === 'approved' || row.card.state === 'sending') && row.sendAtMs !== null && this.h.now() >= row.sendAtMs) {
      // The claim checks the post's scope again (server/outbox/claim.ts): a channel that isn't listed lapses it, it doesn't go out.
      if (row.operation && !this.listed(row.operation)) { this.sendBack(row, raw.lapsed.channel_not_listed); return row }
      const going = whole ? null : batchGoing(row, this.h.now() - row.sendAtMs, raw.resolved.sent)
      if (going) { if (going.card.rev !== row.card.rev) this.h.changed({ actionId: row.card.id, rev: going.card.rev }); return Object.assign(row, going) }
      const n = row.card.batch?.itemCount ?? 0
      row.items = row.items.map(i => (i.n <= n ? { ...i, state: 'sent' as const, result: 'Sent.' } : i))
      const result = row.card.batch ? raw.batchResult.replaceAll('{n}', String(n)) : row.card.purchaseOrder ? orderMade(row.card.purchaseOrder, row.sendAtMs) : row.card.id === raw.refund.id ? raw.refund.result : raw.resolved.sent
      row.card = { ...row.card, state: 'sent', rev: row.card.rev + 1, can: NONE, result }
      row.finalAtMs = row.sendAtMs
      row.sendAtMs = null; this.h.changed({ actionId: row.card.id, rev: row.card.rev }); this.h.followedUp()
    }
    return row
  }
  /** A whole fix that was approved, as far as it has run by now. */
  private ran(row: Row, group: Group<Item>): Row {
    if (row.card.state !== 'approved' && row.card.state !== 'sending') return row
    const { card, steps, ended } = runGroup(row.card, group, this.h.now(), { sent: raw.resolved.sent, failed: raw.resolved.failed, stepStopped: raw.withdrawn.step_stopped })
    if (card.rev === row.card.rev) return row
    row.card = card
    row.group = { ...group, steps }
    this.h.changed({ actionId: card.id, rev: card.rev })
    if (ended) { row.finalAtMs = this.h.now(); this.h.followedUp() }
    return row
  }
  /** The card as a read answers it. `settle` false: as the answer's own response, before the send it starts has run. */
  private view(row: Row, settle = true): ActionCard {
    const { card } = settle ? this.settled(row) : row
    const like = row.like && !isAlone(card) && (card.can.allowOnce || card.can.approve) ? { like: row.like } : {}
    return { ...card, ...like, serverNow: instant(this.h.now()), ...(row.sendAtMs !== null ? { sendAt: instant(row.sendAtMs) } : {}) }
  }
  /** The rows the brand has: only a fix started here where the scenario hides the samples, none on a tool it lacks. */
  private present(): Row[] {
    const samples = this.h.shown()
    // A member sees only their own cards (route 120): not a teammate's, and the refund only as theirs, waiting for an admin.
    const view = this.h.role()
    return this.rows.filter(r => (samples || r.fix) && (!r.operation || this.h.hasTool(operationOf(r.operation).tool)) && (r.only ?? view) === view && (view === 'admin' || r.card.askedBy === this.h.meId))
  }
  private find(id: string): Row {
    const row = this.present().find(r => r.card.id === id)
    if (!row) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    return row
  }
  private conflict(row: Row): never { throw new AgentError('conflict', 'This changed before your answer arrived.', { current: this.view(row) as unknown as Record<string, unknown> }) }

  list(filter: ActionFilter = {}): ActionCard[] {
    return this.present().map(r => this.view(r))
      .filter(c => (!filter.states || filter.states.includes(c.state)) && (!filter.chatId || c.chatId === filter.chatId))
      .sort((a, b) => b.askedAt.ms - a.askedAt.ms)
  }
  get(id: string): ActionCard { return this.view(this.find(id)) }
  /** Whether this card still waits (an answer or a check), as the bell reads it while it draws: never settled here. Null for a card this viewer lacks. */
  waits(id: string): boolean | null {
    // An Admin answers the Member's Larkdesk card as its admins twin (the demo keeps one row per view).
    const row = this.present().find(r => r.card.id === (this.h.role() === 'admin' && id === raw.closeTicket.memberId ? raw.closeTicket.adminId : id))
    return row ? row.card.state === 'waiting' || row.card.state === NEEDS_CHECK : null
  }

  answer(id: string, ifRev: number, choice: ActionChoice, covers?: AnswerCovers, changeNote?: string): ActionCard {
    const row = this.settled(this.find(id))
    const c = row.card
    if (c.rev !== ifRev || c.state !== 'waiting') this.conflict(row)
    const allowed = choice === 'once' ? c.can.allowOnce : choice === 'always' ? c.can.alwaysAllow : choice === 'approve' ? c.can.approve : c.can.deny
    if (!allowed) throw new AgentError('forbidden', "You can't answer this one.")
    if (changeNote !== undefined && (choice !== 'deny' || !cleanOwnWords(changeNote))) throw new AgentError(INVALID, 'That change can’t be sent.')
    // The outbox's gate: no approval while the agent is paused (server/outbox/store.ts), with no card in the refusal.
    if (choice !== 'deny' && this.h.paused()) throw new AgentError('conflict', 'The agent is paused.', { reason: REASON.paused })
    if (row.group) {
      if (!covers || !('steps' in covers) || covers.steps !== row.group.steps.length) throw new AgentError(INVALID, 'That answer names steps this card doesn’t have.')
      row.card = { ...answeredGroup(c, choice === 'deny' ? 'denied' : 'approved', NONE), ...(changeNote !== undefined ? { changeNote } : {}) }
      if (choice === 'deny') { row.finalAtMs = this.h.now(); this.h.followedUp() } else row.group = { ...row.group, approved: { atMs: this.h.now(), rev: row.card.rev } }
      return this.view(row, false)
    }
    if (covers && 'steps' in covers) throw new AgentError(INVALID, 'Only a whole fix names its steps.')
    // A batch's answer names what it saw: the stored items 1 to `upTo` must add up to the totals it sends.
    const shown = covers ? row.items.filter(i => i.n <= covers.upTo) : []
    if (c.batch) {
      if (!covers || covers.upTo > c.batch.itemCount) throw new AgentError('invalid', 'That answer names items this card doesn’t have.')
      if (covers.totals.records !== sum(shown, 'records') || covers.totals.units !== sum(shown, 'units')) throw new AgentError('conflict', 'This changed before your answer arrived.', { reason: TOTALS_CHANGED })
    } else if (covers) throw new AgentError('invalid', 'Only a batch names its items.')
    const batch = c.batch && covers ? { ...c.batch, itemCount: covers.upTo, totals: { ...c.batch.totals, records: covers.totals.records, units: covers.totals.units } } : c.batch
    // A lapse said why the card waited again; an answer moves past it.
    const { lapsed: _lapsed, ...rest } = c
    if (choice === 'deny') {
      row.card = { ...rest, state: 'denied', rev: c.rev + 1, can: NONE, ...(batch ? { batch } : {}), ...(changeNote !== undefined ? { changeNote } : {}) }
      row.items = row.items.map(i => ({ ...i, state: 'withdrawn' as const }))
      row.finalAtMs = this.h.now()
      if (changeNote !== undefined && !row.fix) this.rows = [...this.rows, this.redraft(row, changeNote, madeId(`again${this.h.session}`, ++this.made))]
      this.h.followedUp()
    } else {
      // Always allow grants the operation's permission to the asker, with its default limits, and the card goes
      // out under it.
      // A channel that isn't listed gets no permission (one for it can't stand): the answer lapses as it goes out.
      // A tag card's permission covers its exact tags only (`where`), so another tag still asks.
      const permissionId = choice === 'always' && row.operation && this.listed(row.operation) ? this.grant(row.operation, c.askedBy, row.where, row.routine) : undefined
      // It goes out at once, as the product's (no hold since 2026-12-11): the answer answers it approved, as the
      // server's does, and the next read finds it sent.
      row.sendAtMs = this.h.now()
      row.card = { ...rest, state: 'approved', rev: c.rev + 1, can: NONE, ...(batch ? { batch } : {}), ...(permissionId ? { permissionId } : {}) }
      return this.view(row, false)
    }
    return this.view(row)
  }

  /** "It went out" or "It didn't go out" on a card that needs a check: only its approver (or an admin) says. */
  resolve(id: string, ifRev: number, outcome: ActionResolution): ActionCard {
    const row = this.settled(this.find(id))
    if (row.card.rev !== ifRev || row.card.state !== NEEDS_CHECK) this.conflict(row)
    if (!row.card.can.resolve) throw new AgentError('forbidden', "You can't answer this one.")
    row.card = { ...row.card, state: outcome, rev: row.card.rev + 1, can: NONE, result: raw.resolved[outcome] }
    return this.view(row)
  }
  /**
   * The asker takes back an admins card they asked: the member's own refund. An admin asked none that someone else
   * answers, so for them it is refused as the server would.
   */
  withdraw(id: string, ifRev: number): ActionCard {
    const row = this.settled(this.find(id))
    if (row.card.rev !== ifRev || row.card.state !== 'waiting') this.conflict(row)
    if (!row.card.can.withdraw) throw new AgentError('forbidden', "You can't answer this one.")
    const { waitingFor: _w, ...card } = row.card
    row.card = { ...card, state: 'withdrawn', rev: card.rev + 1, can: NONE }
    return this.view(row)
  }

  /** Someone stops what's left of a bulk change going out (server/outbox/batch/stop-rest.ts). A whole fix's step is out in one pass here, so none offers it. */
  stop(id: string, ifRev: number): ActionCard {
    const row = this.settled(this.find(id))
    if (row.card.rev !== ifRev || !row.card.can.stopRest) this.conflict(row)
    Object.assign(row, batchStopped(row, NONE, raw.batchStopped), { sendAtMs: null, finalAtMs: this.h.now() }); this.h.followedUp(); return this.view(row)
  }
  /** A question asked again in place of the one these cards came with: the ones still waiting are taken back, each whole (server/outbox/replaced.ts). */
  replaced(ids: readonly string[]) {
    for (const row of this.rows.map(r => this.settled(r)).filter(r => ids.includes(r.card.id) && r.card.state === 'waiting' && r.card.askedBy === this.h.meId)) {
      const { waitingFor: _w, lapsed: _l, ...card } = row.card
      row.card = row.group ? answeredGroup(card, 'withdrawn', NONE) : { ...card, state: 'withdrawn', rev: card.rev + 1, can: NONE }
      row.items = row.items.map(i => ({ ...i, state: 'withdrawn' as const }))
      row.finalAtMs = this.h.now(); this.h.changed({ actionId: row.card.id, rev: row.card.rev })
    }
  }

  /** A tool removed (route 171): its cards waiting, or approved and not out yet, are withdrawn, as the server's remove does. */
  connectionRemoved(id: string) { this.over(id, ['waiting', 'approved'], raw.withdrawn.account_changed) }
  /** A connection's tools that are reads now (route 169) run without asking: its waiting cards for one are withdrawn (server/outbox/now-reads.ts). */ toolsRead(id: string, reads: ReadonlySet<string>) { if (reads.has(raw.closeTicket.tool)) this.over(id, ['waiting'], raw.withdrawn.now_reads) }
  private over(id: string, states: ActionCard['state'][], lapsed: string) {
    for (const row of this.rows.map(r => this.settled(r)).filter(r => r.card.tool.accountId === id && states.includes(r.card.state))) {
      const { waitingFor: _w, ...card } = row.card
      Object.assign(row, { card: { ...card, state: 'withdrawn', rev: card.rev + 1, can: NONE, lapsed }, sendAtMs: null, finalAtMs: this.h.now() }); this.h.changed({ actionId: card.id, rev: card.rev + 1 })
    }
  }
  items(id: string, after: number): ActionItemsPage {
    const step = this.present().map(r => this.settled(r)).flatMap(r => r.group?.steps ?? []).find(s => s.card.id === id)
    const row = step ?? this.settled(this.find(id))
    if (!row.card.batch) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    const page = row.items.filter(i => i.n > after).slice(0, ITEMS_PAGE)
    const last = page.at(-1)?.n
    return { items: page.map(visible), ...(last !== undefined && last < row.items.length ? { next: last } : {}) }
  }

  /**
   * The agent was paused: an approval already went out at once (no hold since 2026-12-11) and stays sent, a long bulk change
   * whole; a waiting card takes no approval until it's resumed (`answer`).
   */
  pause() {
    for (const row of this.rows) this.settled(row, true)
  }
  /**
   * The member's own Larkdesk card follows the mark, as the server's answer and claim read it. Marked, it's
   * theirs to answer (a person card, Approve and No); not marked, it waits for an admin and they may withdraw it. An approval
   * whose mark was removed during the hold isn't sent: it waits again (true when it sent the card back).
   *
   * The Member's twin and the mark, as the server has them. While it waits as theirs
   * and the mark stops covering it, it goes to the admins (db/settings.ts, in the mark's own write: a new rev); approved
   * and the mark not covering it at the end of the hold, it lapses (the approver may no longer approve it) and goes to the
   * admins (claim.ts `lapseStmts`). Either way it never comes back to them, the mark returned or not. The mark covers it
   * only as it was when the card was made: written since (moved, removed, put back or saved again), never.
   */
  private memberApproves(row: Row): boolean {
    if (row.card.approverKind !== 'person') return false
    const marked = this.h.membersApprove().includes(raw.closeTicket.connection.accountId)
    if (marked && !row.markMoved) return false
    if (row.card.state === 'waiting') {
      this.toAdmins(row)
      row.card = { ...row.card, rev: row.card.rev + 1, can: row.waitingCan }
      this.h.changed({ actionId: row.card.id, rev: row.card.rev })
      this.h.handedOver({ actionId: row.card.id, rev: row.card.rev, atMs: this.h.now() })
    } else if (row.card.state === 'approved' && row.sendAtMs !== null && this.h.now() >= row.sendAtMs) {
      this.toAdmins(row)
      this.sendBack(row, raw.lapsed.approver_not_allowed)
      return true
    }
    return false
  }
  private toAdmins(row: Row) {
    row.waitingCan = { ...NONE, withdraw: true }
    row.card = { ...row.card, approverKind: 'admins', waitingFor: WAITING_FOR_ADMIN }
  }
  /**
   * The mark was just saved, a new revision whatever it names, so it no longer covers the Member's twin: waiting,
   * it goes to the admins now, as the server's write does; approved, it lapses as it goes out.
   */
  handOver() {
    const row = this.rows.find(r => r.card.id === raw.closeTicket.memberId)
    if (!row) return
    row.markMoved = true
    this.memberApproves(row)
  }

  /**
   * An approved card that didn't go out goes back to waiting: with the server's words for why (`why`), its buttons back, no
   * permission behind it any more, an `action.updated` and a notice to its approver.
   */
  private sendBack(row: Row, why: string) {
    const { permissionId: _p, ...card } = row.card
    row.sendAtMs = null
    row.card = { ...card, state: 'waiting', rev: card.rev + 1, can: row.waitingCan, lapsed: why }
    row.items = row.items.map(i => ({ ...i, state: 'pending' as const }))
    this.h.changed({ actionId: card.id, rev: row.card.rev })
    this.h.sentBack({ actionId: card.id, rev: row.card.rev, atMs: this.h.now() })
  }

  // ---------- permissions (Settings > Auto-approvals, Activity's "Stop allowing this") ----------

  /** An admin's view: everyone's permissions and the brand's; a member's: their own. Newest first. */
  permissions(): Permission[] {
    const admin = this.h.role() === 'admin'
    return this.presentGrants().sort((a, b) => b.grantedAt - a.grantedAt).map(g => permissionOf(g, admin, this.ceilingOf(g.operation)))
  }
  private presentGrants(): Grant[] {
    if (!this.h.shown()) return []
    const admin = this.h.role() === 'admin'
    return this.grants.filter(g => this.h.hasTool(operationOf(g.operation).tool) && this.grantListed(g) && (admin || g.holder === this.h.meId))
  }
  /** Whether an operation's channel, if it posts to one, is listed: a permission for an unlisted one can't stand. */
  private listed(operation: string): boolean {
    const op = operationOf(operation)
    return op.tool !== 'slack' || this.h.listedChannels().includes(op.scope.replace(/^#/, ''))
  }
  private grantListed(g: Grant): boolean { return operationOf(g.operation).tool !== 'slack' || this.h.listedChannels().includes(scopeOf(g).replace(/^#/, '')) }
  /**
   * The channel list changed: a permission to post to a channel no longer listed is revoked, and a post approved but
   * not yet sent goes back to waiting with the server's words (the claim's own scope check, `settled`).
   */
  channelsChanged() {
    this.grants = this.grants.filter(g => this.grantListed(g))
    for (const row of this.rows) this.settled(row)
  }
  /** Stops one permission at the rev it was read at; a stale rev is a conflict with the permission as it is now. */
  removePermission(id: string, ifRev: number): Permission[] {
    const g = this.presentGrants().find(x => x.id === id)
    if (!g) throw new AgentError(NOT_FOUND, 'This permission was already removed.')
    const admin = this.h.role() === 'admin'
    if (g.rev !== ifRev) throw new AgentError('conflict', 'This permission changed first.', { current: permissionOf(g, admin, this.ceilingOf(g.operation)) as unknown as Record<string, unknown> })
    if (!permissionOf(g, admin, this.ceilingOf(g.operation)).can.remove) throw new AgentError(FORBIDDEN, "You can't remove this permission.")
    this.endGrant(g)
    return this.permissions()
  }
  /** A grant ends: what it approved already went out at once (no hold since 2026-12-11); the next call asks again. */
  private endGrant(g: Grant) {
    this.grants = this.grants.filter(x => x !== g)
    for (const row of this.rows) this.settled(row)
  }
  /** The holder's permission for this operation, made now unless one stands already (one grant per holder, operation and scope). */
  private grant(operation: string, holder: string, scope?: string, routine?: { id: string; name: string }): string {
    const have = this.grants.find(g => g.routine?.id === routine?.id && g.operation === operation && g.holder === holder && scopeOf(g) === (scope ?? operationOf(operation).scope))
    if (have) return have.id
    const id = `pg_${this.h.session.padEnd(12, '0').slice(0, 12)}${String(++this.granted).padStart(10, '0')}`
    this.grants.push({ id, rev: 1, operation, holder, grantedBy: this.h.meId, grantedAt: this.h.now(), ...(scope ? { scope } : {}), ...(routine ? { routine } : {}) })
    return id
  }
  /**
   * The alerts mark moved ("an admin marking a channel for alerts is the brand's grant for that channel"): the
   * brand's old standing permission to post ends, and an admin's mark onto `channel` (null: off every channel) makes a new
   * one, for the whole team, at the operation's default limit. A member can't mark, so a member's mark gives none.
   */
  markAlerts(channel: string | null) {
    // A member can't mark (the server's matrix refuses it), so a member's call never takes an admin's permission away.
    if (this.h.role() === 'member') return
    const old = this.grants.find(g => g.operation === POST && g.holder === BRAND && !g.routine)
    if (old) this.endGrant(old)
    if (channel !== null && this.h.role() === 'admin') this.grant(POST, BRAND, `#${channel}`)
  }
  /** The morning summary's channel moved (null: off): its own permission, one post a day after the store check, moves with it. */
  markSummary(channel: string | null) {
    if (this.h.role() === 'member') return
    const old = this.grants.find(g => g.holder === BRAND && g.routine)
    if (old) this.endGrant(old)
    if (channel !== null) this.grant(POST, BRAND, `#${channel}`, routineOf(CHECK_ROUTINE))
  }
  summaryAllowed(channel: string): boolean { return this.grants.some(g => g.holder === BRAND && g.routine !== undefined && scopeOf(g) === `#${channel}`) }
  /** The alerts channel's standing permission as the channel list names it (`NotifyChannel.permission`), or none. */
  alertsPermission(channel: string): { id: string; scope: string; perDay: number } | undefined {
    const g = this.grants.find(x => x.operation === POST && x.holder === BRAND && !x.routine && scopeOf(x) === `#${channel}`)
    return g && this.h.shown() ? { id: g.id, scope: scopeOf(g), perDay: effectivePerDay(POST, this.ceilingOf(POST)) } : undefined
  }

  // ---------- questions (Approvals' "Questions for you") ----------

  /** The open questions asked of this person (`open` false: all of them), oldest first (route 140). Only where the scenario shows the demo's actions. */
  questions(open = true): Question[] {
    if (!this.h.shown()) return []
    return this.asked.filter(r => !open || r.q.state === 'open').map(r => r.q).sort((a, b) => a.askedAt.ms - b.askedAt.ms)
  }
  /** The questions the agent asked in a chat (not the seeded ones), whatever their state, oldest first: each has its own bell notice. */
  chatAsked(): Question[] { return this.questions(false).filter(isChatAsked) }
  askInChat(chatId: string, pending: string, library: Parameters<typeof pendingQuestion>[4]): Extract<MessagePart, { type: 'question' }> { // a script's pending `question` part: a new open question, a card of several or a Library delete card (mock-chat-question.ts)
    const q = pendingQuestion(this.asked.length, chatId, this.h.now(), pending, library); this.asked.push({ q })
    return { type: 'question', questionId: q.id }
  }
  /** The person's choice (one of the options, exactly) or their own words, taken as the server takes them (flow.ts): it closes the question, and the agent's next line joins its chat. */
  answerQuestion(id: string, answer: QuestionReply): Question {
    const row = this.asked.find(r => r.q.id === id)
    if (!row || !this.h.shown()) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    if (row.q.state !== 'open') /* answered already, here or by someone else: the question as it is now, so the card says so */ throw new AgentError('conflict', 'This changed before your answer arrived.', { current: row.q as unknown as Record<string, unknown> })
    const steps = row.q.steps ?? [{ question: row.q.question, options: row.q.options }]
    const answers = storedAnswers(steps, row.q.connect !== undefined || row.q.libraryDelete !== undefined, replyBody(answer))
    if (answers === null) throw new AgentError('invalid', 'Choose one of the options.')
    row.q = { ...row.q, state: 'answered', answer: answers[0]!, ...(row.q.steps === undefined ? {} : { answers }), answeredBy: this.h.meId, answeredAt: instant(this.h.now()) }; this.h.followedUp()
    // A question asked in a chat (not a seeded one, whose late line is `followUps`) resumes it, as the server does.
    if (isChatAsked(row.q) && row.q.chatId !== null) this.h.resumed(row.q.chatId, chatQuestionReply(row.q))
    return row.q
  }

  // ---------- the agent's follow-up in a chat it keeps (the late answer) ----------

  /** The messages of a chat the agent keeps (its history is read, not seeded) as they stood at the start; none for any other chat. */
  messages(chatId: string): StoredMessage[] {
    if (!Object.hasOwn(raw.chats, chatId)) return []
    return raw.chats[chatId]!.messages.map(m => {
      const at = demoAt(m.at)
      const base = { id: m.id, turnId: m.turnId, runId: m.runId, pos: 0, at }
      // The ticket chat names the Admin's card; "View as" a Member, the same card as theirs (its twin).
      const part = m.part?.type === 'ask' && m.part.actionId === raw.closeTicket.adminId && this.h.role() === 'member' ? { ...m.part, actionId: raw.closeTicket.memberId } : m.part
      return m.role === 'user' ? { ...base, role: 'user' as const, text: m.text! } : { ...base, role: 'agent' as const, part: part!, trace: m.trace!, model: m.model! }
    })
  }
  /**
   * What the agent added to that chat after each card it asked was settled and each question was answered (it picks the chat up
   * again: an action's resume turn shows its note, a question's shows none), oldest first. The chat engine places them among
   * what was sent since, by when they happened, and numbers every message once (mock-chat.ts `allMessages`).
   */
  followUps(chatId: string): StoredMessage[] {
    if (!Object.hasOwn(raw.chats, chatId)) return []
    const late: { at: number; list: StoredMessage[] }[] = []
    const reply = (sampleTurn: string, sampleRun: string, atMs: number, text: string, note: boolean, card?: string) => {
      const at = instant(atMs)
      const turn = scoped(this.h.session, sampleTurn), run = scoped(this.h.session, sampleRun)
      const list: StoredMessage[] = [
        ...(note ? [{ id: `${turn}.u`, role: 'event' as const, text: raw.late.event, turnId: turn, runId: run, pos: 0, at }] : []),
        { id: `${turn}.0`, role: 'agent' as const, part: { type: 'text' as const, text }, trace: raw.late.trace, model: 'sonnet', turnId: turn, runId: run, pos: 0, at },
        ...(card !== undefined ? [{ id: `${turn}.1`, role: 'agent' as const, part: { type: 'ask' as const, actionId: card }, trace: raw.late.trace, model: 'sonnet', turnId: turn, runId: run, pos: 0, at }] : []),
      ]
      late.push({ at: atMs, list })
    }
    for (const row of this.rows) {
      const r = Object.hasOwn(raw.resumes, row.card.id) ? raw.resumes[row.card.id] : undefined
      if (!r || row.card.chatId !== chatId) continue
      const c = this.settled(row).card
      if (row.finalAtMs !== undefined && c.changeNote !== undefined) reply(r.turn, r.run, row.finalAtMs + RESUME_AFTER_MS, raw.late.changed.chat, true, this.rows.find(x => x.again === c.id)?.card.id)
      else if ((c.state === 'sent' || c.state === 'denied') && row.finalAtMs !== undefined) reply(r.turn, r.run, row.finalAtMs + RESUME_AFTER_MS, c.state === 'sent' ? r.sent : r.denied, true)
    }
    for (const row of this.asked) {
      const t = Object.hasOwn(raw.late.questionTurns, row.q.id) ? raw.late.questionTurns[row.q.id] : undefined
      const line = row.q.answer === null ? undefined : inOwnWords(row.q) ? row.nextInOwnWords : row.next?.[row.q.answer]
      if (t && line !== undefined && row.q.chatId === chatId && row.q.answeredAt) reply(t.turn, t.run, row.q.answeredAt.ms + RESUME_AFTER_MS, line, false)
    }
    return late.sort((a, b) => a.at - b.at).flatMap(l => l.list)
  }

  // ---------- the ceiling (on each tool's page) ----------

  /** The limits an operation's permissions sit under now: an Admin's edit, else the sample's. */
  private ceilingOf(operation: string): { perDay: number; unitsMax: number } {
    const e = this.ceilingEdits.get(operation)
    const op = operationOf(operation)
    return e ? { perDay: e.perDayMax, unitsMax: e.unitsMax } : { perDay: op.ceilingPerDay, unitsMax: op.ceilingUnitsMax }
  }

  private ceilingRow(r: RawCeiling): CeilingRow {
    const e = this.ceilingEdits.get(r.operation)
    return e
      ? { ...r, enabled: e.enabled, perDayMax: e.perDayMax, unitsMax: e.unitsMax, bulkThreshold: e.bulkThreshold, batchMax: e.batchMax, always: e.always === true, rev: e.rev, updatedAt: instant(e.atMs), updatedBy: e.by }
      : { ...r, always: false, rev: 1, updatedAt: demoAt(raw.ceilingSetAt), updatedBy: null }
  }

  /** Every operation's row, as an Admin reads and edits them (route 150 lets only admins read: a member is refused). */
  ceiling(): CeilingList {
    if (this.h.role() === 'member') throw new AgentError(FORBIDDEN, 'Only admins can see this.')
    return { items: raw.ceiling.map(r => this.ceilingRow(r)), can: { edit: true } }
  }
  /** The rows of some operations, as route 152 serves them: a member reads them too (`edit` false) and may not change one. */
  ceilingOnly(keys: ReadonlySet<string>): { items: CeilingRow[]; edit: boolean } { return { items: raw.ceiling.filter(r => keys.has(r.operation)).map(r => this.ceilingRow(r)), edit: this.h.role() !== 'member' } }
  /** An Admin's change to one operation, as the server takes it: the whole row at the revision read (a stale one is refused with the row as it is now), each limit a whole number within the server's bounds. */
  setCeiling(operation: string, input: UpdateCeilingInput): CeilingRow {
    if (this.h.role() === 'member') throw new AgentError(FORBIDDEN, 'Only admins can change action limits.')
    const base = raw.ceiling.find(c => c.operation === operation)
    if (!base) throw new AgentError(NOT_FOUND, 'No such action.')
    const now = this.ceilingRow(base)
    const rev = this.ceilingEdits.get(operation)?.rev ?? 1
    if (input.ifRev !== rev) throw new AgentError(CONFLICT, 'Someone changed this first.', { current: { ...now } })
    // The server's bounds (shared/contract/ceiling.ts), as plain numbers: that file carries zod, which the demo's bundle doesn't.
    const within = (v: number, max: number) => Number.isSafeInteger(v) && v >= 1 && v <= max
    if (!within(input.perDayMax, 1_000_000_000) || !within(input.unitsMax, 1_000_000_000) || !within(input.bulkThreshold, 5) || !within(input.batchMax, 500) || (input.always === true && !(input.enabled && takesAlways(base)))) {
      throw new AgentError(INVALID, 'This change is outside what is allowed.')
    }
    const { enabled, perDayMax, unitsMax, bulkThreshold, batchMax } = input
    this.ceilingEdits.set(operation, { enabled, perDayMax, unitsMax, bulkThreshold, batchMax, always: enabled && (input.always ?? now.always), rev: rev + 1, by: this.h.meName(), atMs: this.h.now() })
    // As the server does when a limit is lowered: lowering any limit, or switching the action off, ends every auto-approval for it (a card in its
    // hold under one waits for an OK again), so people are asked again.
    if ((now.enabled && !enabled) || perDayMax < now.perDayMax || unitsMax < now.unitsMax || bulkThreshold < now.bulkThreshold || batchMax < now.batchMax) {
      for (const g of this.grants.filter(x => x.operation === operation)) this.endGrant(g)
    }
    return this.ceilingRow(base)
  }
}
