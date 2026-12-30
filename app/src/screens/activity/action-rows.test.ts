// Activity's "Stop allowing this". Ways it could break, written first: a row offers to stop a permission its
// action didn't run under (one on the same tool account, the old guess); a row offers one the viewer may not remove, or
// one already removed; an action a person answered offers any.
import { describe, expect, test } from 'vitest'
import type { ActionCard, Permission } from '../../agent/types'
import { ACTION_ROWS_MAX, actionLine, activityActions, stopAllowing } from './action-rows'
import { timeline } from './timeline'
import type { ActivityRow } from '../../state/derive'

const at = { iso: '2026-11-16T13:00:00.000Z', ms: Date.UTC(2026, 10, 16, 13) }
const NONE: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const tool = { accountId: 'shopify:northline-outdoor', label: 'Shopify' }
const card = (over: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 2, kind: 'ask', state: 'sent', title: 'Add 40 units of stock to item 8012', lines: [], tool, records: 1,
  reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_sam', askedAt: at, serverNow: at, can: NONE, nudgeAlways: false,
  approverKind: 'person', ...over,
})
const permission = (id: string, over: Partial<Permission> = {}): Permission => ({
  id, rev: 1, holder: { kind: 'member', memberId: 'm_sam' }, operation: 'shopify.inventory.restock', title: 'Add stock', tool, scope: 'northline-outdoor',
  perDay: 200, limits: { perDay: 200, unitsMax: 50, unitsLabel: 'stock units', effectivePerDay: 200 }, grantedBy: 'm_sam', grantedAt: at,
  can: { remove: true }, ...over,
})
const STOCK = 'pg_stockAAAAAAAAAAAAAAAA'
const TAGS = 'pg_tagsAAAAAAAAAAAAAAAAA'

describe('Stop allowing this follows the permission the action ran under', () => {
  test('the one the card names, never another on the same tool account', () => {
    const list = [permission(TAGS, { title: 'Add tags to orders', operation: 'shopify.order.tag_add' }), permission(STOCK)]
    expect(stopAllowing(card({ permissionId: STOCK }), list)?.id).toBe(STOCK)
    expect(stopAllowing(card({ permissionId: TAGS }), list)?.title).toBe('Add tags to orders')
  })
  test('none for an action a person answered, even with a permission on its tool account', () => {
    expect(stopAllowing(card(), [permission(STOCK)])).toBeNull()
  })
  test('none once that permission is gone, or when the viewer may not remove it', () => {
    expect(stopAllowing(card({ permissionId: STOCK }), [permission(TAGS)])).toBeNull()
    expect(stopAllowing(card({ permissionId: STOCK }), [permission(STOCK, { can: { remove: false } })])).toBeNull()
  })
})

describe("a connected tool's call reads as a plain sentence, and a read isn't listed", () => {
  const larkdesk = { accountId: 'mcp:larkdesk', label: 'Larkdesk' }
  const call = (over: Partial<ActionCard> = {}): ActionCard => card({
    title: 'Use larkdesk_close_ticket in Larkdesk', tool: larkdesk, plain: { title: 'Close ticket in Larkdesk', reads: false }, ...over,
  })
  test('the line never carries the tool id, from the title or from the sent result', () => {
    const lines = [
      actionLine(call({ result: 'Sent. larkdesk_close_ticket ran', plain: { title: 'Close ticket in Larkdesk', reads: false, result: 'Sent.' } })),
      actionLine(call({ result: 'Sent. larkdesk_close_ticket ran' })),
      actionLine(call({ state: 'denied' })),
      actionLine(call({ state: 'undone' })),
    ]
    expect(lines).toEqual([
      'Close ticket in Larkdesk. Sent.', 'Close ticket in Larkdesk. Sent.',
      'Close ticket in Larkdesk. You said no. Nothing went out.', 'Close ticket in Larkdesk. You took it back. Nothing went out.',
    ])
    for (const l of lines) expect(l).not.toContain('larkdesk_')
  })
  test("the line says the card's own title, so a refund reads the same on both", () => {
    const stripe = { accountId: 'mcp:stripe', label: 'Stripe' }
    const plain = { title: 'Api write in Stripe', reads: false, result: 'Sent.' }
    expect(actionLine(call({ title: 'Refund in Stripe', reviewed: true, tool: stripe, plain }))).toBe('Refund in Stripe. Sent.')
    expect(actionLine(call({ title: 'Bulk create events in Klaviyo (25 records)', plain: { title: 'Bulk create events in Klaviyo', reads: false } }))).toBe('Bulk create events in Klaviyo (25 records). Sent.')
    // A tool whose own name starts with "use" isn't a tool id.
    expect(actionLine(call({ title: 'Use SMS template in Larkdesk', plain: { title: 'Use sms template in Larkdesk', reads: false } }))).toBe('Use SMS template in Larkdesk. Sent.')
  })
  test('a call that only reads is left out, and the cap counts only the rows listed', () => {
    const reads = Array.from({ length: 5 }, (_, i) => call({ id: `ac_READ${i}AAAAAAAAAAAAAAAAA`, state: 'expired', plain: { title: 'Whoami in Larkdesk', reads: true } }))
    const writes = Array.from({ length: ACTION_ROWS_MAX }, (_, i) => card({ id: `ac_WRITE${String(i).padStart(2, '0')}AAAAAAAAAAAAAAA` }))
    const listed = activityActions([...reads, ...writes])
    expect(listed).toHaveLength(ACTION_ROWS_MAX)
    expect(listed.some(c => c.plain?.reads)).toBe(false)
  })
  test("a read-named call stays listed once anything came of it: the name is the server's, so it may write", () => {
    const named = { title: 'Get and archive in Larkdesk', reads: true }
    for (const state of ['sent', 'failed', 'denied', 'needs_check', 'undone', 'withdrawn', 'sending'] as const) {
      expect(activityActions([call({ state, plain: named })]), state).toHaveLength(1)
    }
    for (const state of ['waiting', 'approved', 'expired'] as const) expect(activityActions([call({ state, plain: named })]), state).toEqual([])
  })
})

describe("a built-in write's line names an order as its card does", () => {
  test("the shop's name for the order, never Shopify's id", () => {
    const shopName = `#${1311}`
    const tagged = card({
      title: 'Add a tag to order 7366245810432',
      detail: { rows: [{ ref: 'Order 7366245810432', order: shopName, customer: 'Alex Moore' }] },
    })
    expect(actionLine(tagged)).toBe(`Add a tag to order ${shopName}. Done`)
  })
})

describe("Activity's one timeline", () => {
  const line = (key: string, ms: number) => ({ key, at: { iso: new Date(ms).toISOString(), ms } }) as ActivityRow
  test('actions sit among the lines by time, under their own day, and the days run newest first', () => {
    const days = timeline([
      { day: 'Today', entry: { at: 300, line: line('morning', 300) } },
      { day: 'Today', entry: { at: 100, line: line('early', 100) } },
      { day: 'Fri, Nov 13', entry: { at: 10, line: line('friday', 10) } },
      { day: 'Today', entry: { at: 200, action: card({ id: 'ac_TODAYAAAAAAAAAAAAAAAAA' }) } },
      { day: 'Yesterday', entry: { at: 50, action: card({ id: 'ac_YESTERDAYAAAAAAAAAAAA' }) } },
    ])
    expect(days.map(d => [d.label, d.entries.map(e => e.line?.key ?? e.action!.id)])).toEqual([
      ['Today', ['morning', 'ac_TODAYAAAAAAAAAAAAAAAAA', 'early']],
      ['Yesterday', ['ac_YESTERDAYAAAAAAAAAAAA']],
      ['Fri, Nov 13', ['friday']],
    ])
  })
})
