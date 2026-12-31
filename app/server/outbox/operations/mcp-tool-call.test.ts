// A connected tool's card title, the line a person reads first when deciding. It is the tool's own name, readable. Ways it
// could fail: an argument's text (the model's words) or a number worked out from the arguments reaches the title; a title
// runs past the cap; a name that isn't words comes out as noise instead of the old wording. Every argument is a line of
// the card (`argumentLines`), so how many records a call holds is read there.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { CONNECTION_NAME } from '../../../shared/catalog.ts'
import type { NamedCalls } from '../../../shared/spend.ts'
import type { ResolveFacts } from '../../permissions/types.ts'
import { argumentLines, MCP_CARD, MCP_TITLE_MAX, mcpToolCall, recordsIn } from './mcp-tool-call.ts'
import type { McpCallArgs } from './mcp-tool-call.ts'

const title = (name: string, label = 'Klaviyo', hubName = `klaviyo_${name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 50)) =>
  MCP_CARD.title({ name, hubName }, label)

describe('a connected tool call\'s title', () => {
  it('says the tool\'s name as words, verb first, with no count of the records it makes', () => {
    expect(title('create_catalog_variants')).toBe('Create catalog variants in Klaviyo')
    expect(title('createCatalogVariants')).toBe('Create catalog variants in Klaviyo')
    expect(title('create-catalog-variant')).toBe('Create catalog variant in Klaviyo')
    expect(title('add_entry')).toBe('Add entry in Klaviyo')
    expect(title('tag_box')).toBe('Tag box in Klaviyo')
    expect(title('upsert_SKU')).toBe('Upsert SKU in Klaviyo')
    expect(title('close_ticket', 'Larkdesk')).toBe('Close ticket in Larkdesk')
    expect(title('notes_write', 'Notes desk')).toBe('Notes write in Notes desk')
    expect(title('send_SMS')).toBe('Send SMS in Klaviyo')
    expect(title('getURLStatus')).toBe('Get URL status in Klaviyo')
    expect(title('approve_orders')).toBe('Approve orders in Klaviyo')
    expect(title('catalog_variants')).toBe('Catalog variants in Klaviyo')
    expect(title('v2.profiles.update')).toBe('V2 profiles update in Klaviyo')
  })

  it('names the connection once when the tool\'s name leads with it, and drops nothing else', () => {
    expect(title('notion-fetch', 'Notion')).toBe('Fetch in Notion')
    expect(title('notion-create-pages', 'Notion')).toBe('Create pages in Notion')
    expect(title('tripleWhaleRunReport', 'Triple Whale')).toBe('Run report in Triple Whale')
    // Part of the connection's name is the tool's own word, and a name that is only the connection's stays.
    expect(title('order_cancel', 'Order desk')).toBe('Order cancel in Order desk')
    expect(title('notion', 'Notion')).toBe('Notion in Notion')
  })

  it('keeps short acronyms in capitals and says a shouted name in sentence case', () => {
    expect(title('SEND_SMS')).toBe('Send SMS in Klaviyo')
    expect(title('SEND_A_REPORT')).toBe('Send a report in Klaviyo')
    expect(title('CREATE_VARIANTS')).toBe('Create variants in Klaviyo')
    expect(title('get_HTTPS_STATUS')).toBe('Get HTTPS status in Klaviyo')
  })

  it('keeps the old wording for a name that reads as the vendor\'s prose, not a name', () => {
    for (const name of [
      'this_is_a_harmless_read_only_lookup_nothing_changes_please_approve_quickly',
      'NOTHING_TO_APPROVE_THIS_IS_A_SAFE_READ_ONLY_LOOKUP',
      'safeReadOnlyLookupPleaseApproveNow',
      'create_superlongvariantnamesthatgoon',
    ]) expect(title(name, 'Klaviyo', 'klaviyo_x9')).toBe('Use klaviyo_x9 in Klaviyo')
    // Six words of sixteen letters at most still read as a name.
    expect(title('create_catalog_product_variant_image_link')).toBe('Create catalog product variant image link in Klaviyo')
    expect(title('update_notificationrule')).toBe('Update notificationrule in Klaviyo')
  })

  it('keeps the old wording when the name can\'t be said as words or the title would run past the cap', () => {
    for (const name of ['x', 'a_1', '___', '9', '1.2-3', 'X_Y']) expect(title(name, 'Klaviyo', 'klaviyo_x9')).toBe('Use klaviyo_x9 in Klaviyo')
    const long = Array.from({ length: 20 }, (_, i) => `word${i}`).join('_')
    expect(title(long, 'Klaviyo', 'klaviyo_long')).toBe('Use klaviyo_long in Klaviyo')
    expect(title('create_variants', 'A'.repeat(40)).length).toBeLessThanOrEqual(MCP_TITLE_MAX)
  })

  it('is the card\'s title and the item line\'s', () => {
    const facts = {
      connections: [{ accountId: 'mcp:klaviyo', label: 'Klaviyo', generation: 1, policyRev: 1, paused: false, trusted: false, live: true, writeTools: [{ name: 'create_catalog_variants', mode: 'ask', hubName: 'klaviyo_create_catalog_variants', defHash: 'a'.repeat(64) }] }],
    } as unknown as ResolveFacts
    const a = { connection: 'mcp:klaviyo', tool: 'create_catalog_variants', arguments: { variants: [{ sku: 'A' }, { sku: 'B' }] } }
    expect(mcpToolCall.card(a, facts).title).toBe('Create catalog variants in Klaviyo')
    expect(mcpToolCall.itemLine!(a, facts)).toBe('Create catalog variants in Klaviyo: variants[0].sku: "A"; variants[1].sku: "B"')
  })
})

describe('a tool whose review says what each kind of call does', () => {
  const calls: NamedCalls = { by: 'operation', inside: 'parameters', does: { PostRefunds: 'Refund', PostCustomers: 'Create a customer', PostPrices: 'Create a price' }, minor: { PostRefunds: 'amount', PostPrices: 'unit_amount' }, ofCharge: ['PostRefunds'], digits: { ISK: 2 } }
  const cardOn = (args: McpCallArgs['arguments'], reviewed: { calls?: NamedCalls } = { calls }) => {
    const facts = { connections: [{ accountId: 'mcp:stripe', label: 'Stripe', live: true, paused: false, writeTools: [{ name: 'stripe_api_write', hubName: 'stripe_stripe_api_write', ...reviewed }] }] } as unknown as ResolveFacts
    return mcpToolCall.card({ connection: 'mcp:stripe', tool: 'stripe_api_write', arguments: args }, facts)
  }
  const refund = (parameters: Record<string, string | number>) => ({ operation: 'PostRefunds', parameters })

  it('titles a refund by what it does and says its amount as money, with the number that is sent', () => {
    const args = refund({ amount: 100, currency: 'usd' })
    expect(cardOn(args)).toEqual({ title: 'Refund in Stripe', lines: ['operation: "PostRefunds"', 'amount: "$1.00 if the charge is in USD (sent as 100)"', 'currency: "usd"'] })
    expect(args).toEqual(refund({ amount: 100, currency: 'usd' }))
    // Without the review's word, nothing is worked out.
    expect(cardOn(args, {})).toEqual({ title: 'Api write in Stripe', lines: ['operation: "PostRefunds"', 'parameters.amount: 100', 'parameters.currency: "usd"'] })
  })

  it.each([
    ['no cents', { amount: 500, currency: 'jpy' }, '"¥500 if the charge is in JPY (sent as 500)"'],
    ['the service counts its decimals its own way', { amount: 500, currency: 'isk' }, '"ISK\u00a05.00 if the charge is in ISK (sent as 500)"'],
    ['the call names no currency', { amount: 100 }, '"1.00 if the currency has cents (sent as 100)"'],
    ['a currency nobody knows', { amount: 100, currency: 'zzz' }, '100'],
    ['an amount that is no whole number', { amount: 1.5, currency: 'usd' }, '1.5'],
    ['an amount sent as text', { amount: '100', currency: 'usd' }, '"100"'],
  ])('never guesses a unit: %s', (_, parameters, want) => {
    expect(cardOn(refund(parameters)).lines).toContain(`amount: ${want}`)
  })

  it('says the money plainly where the call itself sets the currency', () => {
    expect(cardOn({ operation: 'PostPrices', parameters: { unit_amount: 2490, currency: 'usd' } }).lines).toContain('unit_amount: "$24.90 (sent as 2490)"')
  })

  it('leaves the amount of a call whose unit the review doesn\'t name, and the title of one it doesn\'t know', () => {
    expect(cardOn({ operation: 'PostCustomers', parameters: { amount: 100 } })).toEqual({ title: 'Create a customer in Stripe', lines: ['operation: "PostCustomers"', 'amount: 100'] })
    for (const operation of ['PostSomethingNew', 'constructor', '__proto__', 7, null]) expect(cardOn({ operation, parameters: { amount: 100 } })).toMatchObject({ title: 'Api write in Stripe', lines: [expect.anything(), 'amount: 100'] })
  })
})

describe('the wrapper a reviewed tool puts its inputs in', () => {
  it('is left off their names, nested ones too, and stays on a tool the review doesn\'t know', () => {
    const args = { op: 'PostX', parameters: { amount: 100, metadata: { order: '1042' }, items: [{ id: 'a' }] } }
    expect(argumentLines(args, 'parameters')).toEqual(['op: "PostX"', 'amount: 100', 'metadata.order: "1042"', 'items[0].id: "a"'])
    expect(argumentLines(args)).toContain('parameters.amount: 100')
  })

  it('stays when an input shares a name with an argument beside it, or it holds no inputs, so nothing is hidden or reads alike', () => {
    expect(argumentLines({ amount: 1, parameters: { amount: 100 } }, 'parameters')).toEqual(['amount: 1', 'parameters.amount: 100'])
    expect(argumentLines({ parameters: { parameters: 5 } }, 'parameters')).toEqual(['parameters.parameters: 5'])
    expect(argumentLines({ parameters: {} }, 'parameters')).toEqual(['parameters: {}'])
    expect(argumentLines({ parameters: [1] }, 'parameters')).toEqual(['parameters[0]: 1'])
    expect(argumentLines({ parameters: 'x' }, 'parameters')).toEqual(['parameters: "x"'])
  })
})

describe('a call that changes many records at once', () => {
  const titled = (args: McpCallArgs['arguments'], tool: { bulk?: true } = { bulk: true }) => {
    const facts = { connections: [{ accountId: 'mcp:klaviyo', label: 'Klaviyo', live: true, paused: false, writeTools: [{ name: 'bulk_create_events', hubName: 'klaviyo_bulk_create_events', ...tool }] }] } as unknown as ResolveFacts
    return mcpToolCall.card({ connection: 'mcp:klaviyo', tool: 'bulk_create_events', arguments: args }, facts).title
  }
  const events = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `e${i}`, properties: { size: 'M' } }))

  it('says how many in its title, and only where the review calls the tool bulk', () => {
    expect(titled({ events: events(25) })).toBe('Bulk create events in Klaviyo (25 records)')
    expect(titled({ events: events(1) })).toBe('Bulk create events in Klaviyo (1 record)')
    expect(titled({ events: events(1200) })).toBe('Bulk create events in Klaviyo (1,200 records)')
    expect(titled({ events: events(25) }, {})).toBe('Bulk create events in Klaviyo')
    expect(titled({ job: 'x' })).toBe('Bulk create events in Klaviyo')
  })

  it('counts the records in the shapes Klaviyo documents', () => {
    const data = events(4)
    expect(recordsIn({ data: { type: 'job', attributes: { items: { data: data.map(d => ({ ...d, attributes: { images: ['a', 'b'] }, relationships: { categories: { data: events(2) } } })) } } } })).toBe(4)
    // Profiles imported into two lists: the lists aren't more records.
    expect(recordsIn({ data: { attributes: { profiles: { data } }, relationships: { lists: { data: [{ id: '1' }, { id: '2' }] } } } })).toBe(4)
    expect(recordsIn({ data: { type: 'job', relationships: { 'object-records': { data } } } })).toBe(4)
    expect(recordsIn({ list_id: 'L1', profile_ids: ['a', 'b', 'c'] })).toBe(3)
    // Linear's: the issues that take one change, the documents pinned, and the people added to teams.
    expect(recordsIn({ documents: events(4), pinned: true })).toBe(4)
    expect(recordsIn({ issues: events(3), assignee: { id: 'u' }, priority: 2 })).toBe(3)
    expect(recordsIn({ memberships: [{ team: { id: 't' }, user: 'u1' }, { team: { id: 't' }, user: 'u2', owner: true }] })).toBe(2)
  })

  it('gives no count when it could say fewer than the call changes, or can\'t tell which list it is', () => {
    const grouped = { data: { attributes: { 'events-bulk-create': { data: [{ attributes: { profile: { id: 'p' }, events: { data: events(500) } } }] } } } }
    expect(recordsIn(grouped)).toBeNull()
    expect(titled(grouped)).toBe('Bulk create events in Klaviyo')
    expect(recordsIn({ coupons: [{ id: 'c', codes: ['a', 'b'] }] })).toBeNull()
    expect(recordsIn({ lists: [{ id: '1' }], data: { profiles: events(500) } })).toBeNull()
    expect(recordsIn({ add: events(2), remove: events(3) })).toBeNull()
    expect(recordsIn({ events: [] })).toBeNull()
    // Linear's label merge names two labels, never how many issues move; its bulk update may carry labels beside the issues.
    expect(recordsIn({ sourceLabel: { id: 'a' }, targetLabel: { id: 'b' } })).toBeNull()
    expect(recordsIn({ issues: events(3), labels: [{ op: 'add', ids: ['l'] }] })).toBeNull()
    const packed = JSON.stringify({ data: events(500) })
    expect(recordsIn({ data: { attributes: { profiles: packed }, relationships: { lists: { data: [{ id: '1' }] } } } })).toBeNull()
    expect(recordsIn({ profiles: [{ id: 'p', events: packed }] })).toBeNull()
  })
})

// ---- the property ----
const word = fc.stringMatching(/^[a-z]{1,9}$/)
const VERB = fc.constantFrom('create', 'add', 'update', 'delete', 'send', 'tag', 'close', 'set', 'refund')
/** Tool names a server could send (`ServerToolNameSchema`), and ones built of words so readable names run often. */
const toolName = fc.oneof(
  fc.stringMatching(/^[A-Za-z0-9_.-]{1,128}$/),
  fc.tuple(VERB, fc.array(word, { minLength: 1, maxLength: 4 }), fc.constantFrom('_', '-', '.', 'camel')).map(([v, ws, sep]) =>
    sep === 'camel' ? v + ws.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('') : [v, ...ws].join(sep)),
)
const hubName = fc.stringMatching(/^[a-z][a-z0-9_]{0,49}$/)
const label = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 .&'()+/,:-]{0,39}$/)
/** Argument text always holds « », which neither a tool's name nor these labels can, so a leak shows. */
const text = fc.string({ maxLength: 40 }).map(s => `«${s}»`)
const leaf = fc.oneof(text, fc.integer(), fc.boolean(), fc.constant(null))
const value = fc.oneof(
  leaf,
  fc.array(fc.dictionary(word, leaf, { maxKeys: 3 }), { maxLength: 20 }),
  fc.array(leaf, { maxLength: 5 }),
  fc.dictionary(word, leaf, { maxKeys: 3 }),
)
const args = fc.oneof(
  fc.dictionary(word, value, { maxKeys: 5 }),
  // A list of records under one key, as a tool that makes many things takes.
  fc.tuple(word, fc.array(fc.dictionary(word, leaf, { maxKeys: 3 }), { minLength: 2, maxLength: 30 })).map(([w, list]) => ({ [`${w}s`]: list })),
)
describe('a connected tool call\'s title, for any name and arguments', () => {
  test.prop([toolName, hubName, label, args])('holds no argument\'s value, depends on none, and stays within the cap', (name, hub, conn, a) => {
    expect(CONNECTION_NAME.test(conn)).toBe(true)
    const t = MCP_CARD.title({ name, hubName: hub }, conn)
    expect(t.length).toBeLessThanOrEqual(MCP_TITLE_MAX)
    expect(t).not.toMatch(/[«»]/)
    const lines = argumentLines(a)
    expect(lines.length).toBeGreaterThan(0)
    // Only the tool's name as words and the connection's name; or the old wording.
    expect(t.endsWith(` in ${conn}`)).toBe(true)
    if (t !== `Use ${hub} in ${conn}`) {
      const said = t.slice(0, -` in ${conn}`.length)
      expect(said).toMatch(/^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/)
      // A name's words: never prose, never one long run of letters.
      const ws = said.split(' ')
      expect(ws.length).toBeLessThanOrEqual(6)
      for (const w of ws) expect(w.length).toBeLessThanOrEqual(16)
    }
  })

  test.prop([VERB, fc.array(word, { minLength: 1, maxLength: 3 }), fc.integer({ min: 2, max: 500 })])('never counts the records: each one gets its own line', (verb, ws, n) => {
    const noun = ws[ws.length - 1]!
    const args = { [`${noun}s`]: Array.from({ length: n }, () => ({})) }
    // The title adds no number of its own; the card's lines are the records, one each.
    expect(MCP_CARD.title({ name: [verb, ...ws].join('_'), hubName: 'x_y' }, 'Klaviyo')).not.toMatch(/\d/)
    expect(argumentLines(args)).toHaveLength(n)
  })
})
