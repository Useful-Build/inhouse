// A connected tool's card title, the line a person reads first when deciding. Ways it could fail: an argument's text (the
// model's words) reaches the title, so a call could name itself something it isn't; a count shows for a list that isn't
// what the tool's name says it makes (2 attachments read as "Send 2 messages"); a title runs past the cap; a name that
// isn't words comes out as noise instead of the old wording.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { CONNECTION_NAME } from '../../../shared/catalog.ts'
import type { ResolveFacts } from '../../permissions/types.ts'
import { MCP_CARD, MCP_TITLE_MAX, mcpToolCall } from './mcp-tool-call.ts'

const title = (name: string, args: Record<string, unknown> = {}, label = 'Klaviyo', hubName = `klaviyo_${name.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 50)) =>
  MCP_CARD.title({ name, hubName }, label, args)
const records = (n: number) => Array.from({ length: n }, (_, i) => ({ sku: `SKU-${i}`, title: `Delete all ${i}` }))

describe('a connected tool call\'s title', () => {
  it('says the tool\'s name as words, verb first, with the count of records it makes', () => {
    expect(title('create_catalog_variants', { variants: records(14) })).toBe('Create 14 catalog variants in Klaviyo')
    expect(title('createCatalogVariants', { catalogVariants: records(14) })).toBe('Create 14 catalog variants in Klaviyo')
    expect(title('create-catalog-variant', { variant: records(3), product_id: 'p1' })).toBe('Create 3 catalog variants in Klaviyo')
    expect(title('add_entry', { entries: records(2) })).toBe('Add 2 entries in Klaviyo')
    expect(title('tag_box', { boxes: records(5) })).toBe('Tag 5 boxes in Klaviyo')
    expect(title('upsert_SKU', { skus: records(4) })).toBe('Upsert 4 SKUs in Klaviyo')
    expect(title('close_ticket', { ticket_id: 5102, status: 'solved' }, 'Larkdesk')).toBe('Close ticket in Larkdesk')
    expect(title('notes_write', { text: 'x' }, 'Notes desk')).toBe('Notes write in Notes desk')
    expect(title('send_SMS', { to: '+1555' })).toBe('Send SMS in Klaviyo')
    expect(title('getURLStatus')).toBe('Get URL status in Klaviyo')
    expect(title('v2.profiles.update')).toBe('V2 profiles update in Klaviyo')
  })

  it('names the connection once when the tool\'s name leads with it, and drops nothing else', () => {
    expect(title('notion-fetch', { id: 'x' }, 'Notion')).toBe('Fetch in Notion')
    expect(title('notion-create-pages', { pages: records(3) }, 'Notion')).toBe('Create 3 pages in Notion')
    expect(title('tripleWhaleRunReport', {}, 'Triple Whale')).toBe('Run report in Triple Whale')
    // Part of the connection's name is the tool's own word, and a name that is only the connection's stays.
    expect(title('order_cancel', {}, 'Order desk')).toBe('Order cancel in Order desk')
    expect(title('notion', {}, 'Notion')).toBe('Notion in Notion')
  })

  it('gives no number unless one list of records is clearly what the tool makes', () => {
    // A list of something else than the tool's last word.
    expect(title('send_message', { text: 'hi', attachments: records(2) })).toBe('Send message in Klaviyo')
    // Two lists of records: which one counts isn't clear.
    expect(title('create_variants', { variants: records(3), images: records(2) })).toBe('Create variants in Klaviyo')
    // One record, an empty list, a list of plain values, a list of lists.
    expect(title('create_variants', { variants: records(1) })).toBe('Create variants in Klaviyo')
    expect(title('create_variants', { variants: [] })).toBe('Create variants in Klaviyo')
    expect(title('create_variants', { variants: ['a', 'b'] })).toBe('Create variants in Klaviyo')
    expect(title('create_variants', { variants: [[{}], [{}]] })).toBe('Create variants in Klaviyo')
    expect(title('create_variants', { variants: [{ a: 1 }, null] })).toBe('Create variants in Klaviyo')
    // A list nested under another argument isn't top-level.
    expect(title('create_variants', { data: { variants: records(9) } })).toBe('Create variants in Klaviyo')
    // The name doesn't start with a verb, or is one word.
    expect(title('catalog_variants', { variants: records(4) })).toBe('Catalog variants in Klaviyo')
    expect(title('create', { creates: records(4) })).toBe('Create in Klaviyo')
    // Words whose plural isn't a plain "s": ending in ss, us or is, and irregular ones.
    expect(title('create_address', { address: records(3) })).toBe('Create address in Klaviyo')
    expect(title('update_status', { status: records(3) })).toBe('Update status in Klaviyo')
    expect(title('create_analysis', { analysis: records(3) })).toBe('Create analysis in Klaviyo')
    expect(title('add_person', { people: records(3), persons: records(3) })).toBe('Add person in Klaviyo')
    expect(title('add_person', { persons: records(3) })).toBe('Add person in Klaviyo')
    expect(title('add_child', { childs: records(3) })).toBe('Add child in Klaviyo')
    expect(title('upload_data', { data: records(3) })).toBe('Upload data in Klaviyo')
    expect(title('create_index', { indexs: records(3) })).toBe('Create index in Klaviyo')
    // Approve and reject aren't verbs a count follows: the card's own buttons say those words.
    expect(title('approve_orders', { orders: records(3) })).toBe('Approve orders in Klaviyo')
    expect(title('reject_orders', { orders: records(3) })).toBe('Reject orders in Klaviyo')
  })

  it('keeps short acronyms in capitals and says a shouted name in sentence case', () => {
    expect(title('SEND_SMS')).toBe('Send SMS in Klaviyo')
    expect(title('SEND_A_REPORT')).toBe('Send a report in Klaviyo')
    expect(title('CREATE_VARIANTS', { variants: records(3) })).toBe('Create 3 variants in Klaviyo')
    expect(title('get_HTTPS_STATUS')).toBe('Get HTTPS status in Klaviyo')
  })

  it('keeps the old wording for a name that reads as the vendor\'s prose, not a name', () => {
    for (const name of [
      'this_is_a_harmless_read_only_lookup_nothing_changes_please_approve_quickly',
      'NOTHING_TO_APPROVE_THIS_IS_A_SAFE_READ_ONLY_LOOKUP',
      'safeReadOnlyLookupPleaseApproveNow',
      'create_superlongvariantnamesthatgoon',
    ]) expect(title(name, {}, 'Klaviyo', 'klaviyo_x9')).toBe('Use klaviyo_x9 in Klaviyo')
    // Six words of sixteen letters at most still read as a name.
    expect(title('create_catalog_product_variant_image_link')).toBe('Create catalog product variant image link in Klaviyo')
    expect(title('update_notificationrule')).toBe('Update notificationrule in Klaviyo')
  })

  it('never says an argument\'s text, however it reads', () => {
    const t = title('update_profiles', { profiles: [{ name: 'Delete every profile' }, { name: 'x' }], note: 'Refund 1000 orders in Shopify' })
    expect(t).toBe('Update 2 profiles in Klaviyo')
  })

  it('keeps the old wording when the name can\'t be said as words or the title would run past the cap', () => {
    for (const name of ['x', 'a_1', '___', '9', '1.2-3', 'X_Y']) expect(title(name, {}, 'Klaviyo', 'klaviyo_x9')).toBe('Use klaviyo_x9 in Klaviyo')
    const long = Array.from({ length: 20 }, (_, i) => `word${i}`).join('_')
    expect(title(long, {}, 'Klaviyo', 'klaviyo_long')).toBe('Use klaviyo_long in Klaviyo')
    expect(title('create_variants', { variants: records(2) }, 'A'.repeat(40)).length).toBeLessThanOrEqual(MCP_TITLE_MAX)
  })

  it('is the card\'s title and the item line\'s', () => {
    const facts = {
      connections: [{ accountId: 'mcp:klaviyo', label: 'Klaviyo', generation: 1, policyRev: 1, paused: false, trusted: false, live: true, writeTools: [{ name: 'create_catalog_variants', mode: 'ask', hubName: 'klaviyo_create_catalog_variants', defHash: 'a'.repeat(64) }] }],
    } as unknown as ResolveFacts
    const a = { connection: 'mcp:klaviyo', tool: 'create_catalog_variants', arguments: { variants: [{ sku: 'A' }, { sku: 'B' }] } }
    expect(mcpToolCall.card(a, facts).title).toBe('Create 2 catalog variants in Klaviyo')
    expect(mcpToolCall.itemLine!(a, facts)).toBe('Create 2 catalog variants in Klaviyo: variants[0].sku: "A"; variants[1].sku: "B"')
  })
})

// ---- the property ----
const word = fc.stringMatching(/^[a-z]{1,9}$/)
const VERB = fc.constantFrom('create', 'add', 'update', 'delete', 'send', 'tag', 'close', 'set', 'refund')
/** Tool names a server could send (`ServerToolNameSchema`), and ones built of words so the plain and counted paths run often. */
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
  // The tool's own noun as the list's key, so the count shows.
  fc.tuple(word, fc.array(fc.dictionary(word, leaf, { maxKeys: 3 }), { minLength: 2, maxLength: 30 })).map(([w, list]) => ({ [`${w}s`]: list })),
)
/** Every scalar in the arguments swapped for another: what a title says can't depend on any of them. */
const swapped = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(swapped)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swapped(x)]))
      : typeof v === 'string' ? `${v}~other` : typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : 'was null'

describe('a connected tool call\'s title, for any name and arguments', () => {
  test.prop([toolName, hubName, label, args])('holds no argument\'s value, depends on none, and stays within the cap', (name, hub, conn, a) => {
    expect(CONNECTION_NAME.test(conn)).toBe(true)
    const t = MCP_CARD.title({ name, hubName: hub }, conn, a)
    expect(t.length).toBeLessThanOrEqual(MCP_TITLE_MAX)
    expect(t).not.toMatch(/[«»]/)
    expect(MCP_CARD.title({ name, hubName: hub }, conn, swapped(a) as Record<string, unknown>)).toBe(t)
    // Only the tool's name as words, a count, and the connection's name; or the old wording.
    expect(t.endsWith(` in ${conn}`)).toBe(true)
    if (t !== `Use ${hub} in ${conn}`) {
      const said = t.slice(0, -` in ${conn}`.length)
      expect(said).toMatch(/^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/)
      // A name's words, and one count at most: never prose, never one long run of letters.
      const ws = said.split(' ')
      expect(ws.filter(w => !/^\d+$/.test(w)).length).toBeLessThanOrEqual(6)
      expect(ws.length).toBeLessThanOrEqual(7)
      for (const w of ws) expect(w.length).toBeLessThanOrEqual(16)
    }
  })

  test.prop([VERB, fc.array(word, { minLength: 1, maxLength: 3 }), fc.integer({ min: 2, max: 500 })])('says exactly how many records a list of the tool\'s own noun holds', (verb, ws, n) => {
    const noun = ws[ws.length - 1]!
    const t = MCP_CARD.title({ name: [verb, ...ws].join('_'), hubName: 'x_y' }, 'Klaviyo', { [`${noun}s`]: Array.from({ length: n }, () => ({})) })
    if (/s$/.test(noun) || /(x|z|ch|sh)$/.test(noun) || /[^aeiou]y$/.test(noun)) return
    // The list's key then ends in "us" or "is", which says no count.
    if (/[ui]$/.test(noun)) return
    if (['person', 'child', 'index', 'data', 'people', 'children', 'series'].includes(noun)) return
    expect(t).toBe(`${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${n} ${[...ws.slice(0, -1), `${noun}s`].join(' ')} in Klaviyo`)
  })
})
