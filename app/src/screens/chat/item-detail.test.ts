// A row with the store's facts (Stage 1 M3 card details, PR 555, issue 578). Ways it could break, written first:
//  - the record shows the order's id with a `#` (reads as the shop's order number) when the store gave its real name;
//  - the customer or the total is missing, or the change the person approves drops out of the row;
//  - a part of a list, a deleted order or product, or a note-only detail reads as something else;
//  - a draft order's row names variants by id when the products were read.
import { describe, expect, test } from 'vitest'
import { cardTitle, detailRows, detailWords, NOT_IN_STORE, plainLines, rowView } from './item-detail'

/** An order's name ("#" and its number), built so no literal reads as a colour to the token check. */
const name = (n: number) => `#${n}`
const row = { ref: 'Order 9001', change: 'add VIP' }
const order = (n: number, o: Record<string, unknown> = {}) => ({ ref: `Order ${n}`, order: name(3900 + n - 9000), customer: 'Alex Moore', amount: '$642.10', currency: 'USD', ...o })

describe('rowView', () => {
  test('no detail: the server row as it is', () => {
    expect(rowView(row)).toEqual({ ref: 'Order 9001', main: 'add VIP' })
    expect(rowView({ ...row, amount: '+20' }, null)).toEqual({ ref: 'Order 9001', main: 'add VIP', amount: '+20' })
  })
  test('one order: its name, its customer, the change under it, and its total', () => {
    expect(rowView(row, { rows: [order(9001)] })).toEqual({ ref: name(3901), main: 'Alex Moore', sub: 'add VIP', amount: '$642.10' })
  })
  test('a guest order keeps the change as its main words; a deleted order says so', () => {
    expect(rowView(row, { rows: [order(9001, { customer: undefined })] })).toEqual({ ref: name(3901), main: 'add VIP', amount: '$642.10' })
    expect(rowView(row, { rows: [{ ref: 'Order 9001', notFound: true }] })).toEqual({ ref: 'Order 9001', main: NOT_IN_STORE, sub: 'add VIP' })
  })
  test('an order the write app can\u2019t reach keeps the change as its main words, with the note under it', () => {
    expect(rowView(row, { rows: [{ ref: 'Order 9001' }], note: 'Why.' })).toEqual({ ref: 'Order 9001', main: 'add VIP', note: 'Why.' })
  })
  test('several orders in one item: every name and customer, no single total', () => {
    const v = rowView({ ref: 'Orders 9001, 9002', change: 'add VIP' }, { rows: [order(9001), order(9002, { customer: 'Priya Shah', amount: '$1,208.00' })] })
    expect(v).toEqual({ ref: `${name(3901)}, ${name(3902)}`, main: 'Alex Moore, Priya Shah', sub: 'add VIP' })
  })
  test('a draft order names its products; a deleted one and the server row stay visible', () => {
    const draft = { ref: '', change: '2 × variant 7001, 1 × variant 7009' }
    expect(rowView(draft, { rows: [{ ref: 'Variant 7001', product: 'Linen shirt, M', sku: 'LIN-M', quantity: 2 }, { ref: 'Variant 7009', quantity: 1, notFound: true }] }))
      .toEqual({ ref: '', main: '2 × Linen shirt, M, 1 × Variant 7009 (not in the store now)', sub: '2 × variant 7001, 1 × variant 7009' })
  })
  test('a note with no rows is said quietly under the row', () => {
    expect(rowView({ ref: '', change: '2 × variant 7001' }, { rows: [], note: 'Product names couldn’t be read.' }))
      .toEqual({ ref: '', main: '2 × variant 7001', note: 'Product names couldn’t be read.' })
  })
})

describe('a single card\'s rows and the search words', () => {
  test('one row per order or line', () => {
    expect(detailRows({ rows: [order(9001)] })).toEqual([{ ref: name(3901), main: 'Alex Moore', amount: '$642.10' }])
    expect(detailRows({ rows: [{ ref: 'Variant 7001', product: 'Linen shirt, M', sku: 'LIN-M', quantity: 2 }] })).toEqual([{ ref: '', main: '2 × Linen shirt, M', sub: 'LIN-M' }])
  })
  test('a refund split over payments: one row for each, with its share', () => {
    expect(detailRows({ rows: [{ ref: 'Payment 1', product: 'Gift card', amount: '$10.00' }, { ref: 'Payment 2', product: 'Visa', amount: '$14.90' }] }))
      .toEqual([{ ref: '', main: 'To Gift card', amount: '$10.00' }, { ref: '', main: 'To Visa', amount: '$14.90' }])
  })
  test('the search reads names, customers and products', () => {
    expect(detailWords({ rows: [order(9001), { ref: 'Variant 7001', product: 'Linen shirt, M', sku: 'LIN-M', quantity: 1 }] }))
      .toEqual([name(3901), 'Alex Moore', 'Linen shirt, M', 'LIN-M'])
    expect(detailWords(undefined)).toEqual([])
  })
})

describe('a card for several orders', () => {
  const lines = ['Orders: 9001, 9002']
  test.each([['nothing was read', undefined], ['only one order has a row', { rows: [order(9001)] }]])('keeps its orders line when %s', (_, detail) => {
    expect(plainLines({ lines, detail })).toEqual(lines)
  })
  test('names each order once, by its row, when every order has one', () => {
    const detail = { rows: [order(9001), { ref: 'Order 9002', notFound: true as const }] }
    expect(plainLines({ lines, detail })).toEqual([])
    expect(detailRows(detail).map(r => r.ref)).toEqual([name(3901), 'Order 9002'])
  })
})

describe('a draft order’s card lines', () => {
  test('drop the variant ids once the store’s rows name them, and keep the note and any line it did not name', () => {
    const lines = ['2 × variant 7001', '1 × variant 7003', 'Note: gift']
    const detail = { rows: [{ ref: 'Variant 7001', product: 'Linen shirt, M', quantity: 2 }] }
    expect(plainLines({ lines, detail })).toEqual(['1 × variant 7003', 'Note: gift'])
    expect(plainLines({ lines, detail: { rows: [], note: 'Product names couldn’t be read.' } })).toEqual(lines)
  })
})

describe('cardTitle', () => {
  // A real store's order: Shopify's id is a long number, its name the short one the shop and its people use.
  const real = (o: Record<string, unknown> = {}) => ({ rows: [{ ref: 'Order 7366245810432', order: name(1311), customer: 'Alex Moore', ...o }] })
  test.each([
    ['a tag', 'Add a tag to order 7366245810432', real(), `Add a tag to order ${name(1311)}`],
    ['a refund', 'Refund $5.00 (USD) on order 7366245810432', real(), `Refund $5.00 (USD) on order ${name(1311)}`],
    ['a name with a "$" in it, said as it is', 'Add a tag to order 7366245810432', real({ order: 'NL$&1311' }), 'Add a tag to order NL$&1311'],
  ])('%s names the order the way the shop shows it', (_what, title, detail, shown) => {
    expect(cardTitle({ title, detail })).toBe(shown)
  })
  test.each([
    ['no detail (the store wasn\'t read)', 'Add a tag to order 7366245810432', undefined],
    ['an order the store no longer has', 'Add a tag to order 7366245810432', { rows: [{ ref: 'Order 7366245810432', notFound: true as const }] }],
    ['a name that is the same number', 'Add a tag to order 4512', { rows: [{ ref: 'Order 4512', order: name(4512) }] }],
    ['a title that names another order', 'Add a tag to order 73662458104', real()],
    ['a note with no rows', 'Create a draft order of 2 items', { rows: [], note: 'Product names couldn’t be read.' }],
    ['several orders', 'Add a tag to 2 orders', { rows: [order(9001), order(9002)] }],
  ])('%s keeps the server\'s title', (_what, title, detail) => {
    expect(cardTitle({ title, detail })).toBe(title)
  })
})

describe('a refund', () => {
  const sold = { ref: 'Line 90011', product: 'Linen shirt, M', sku: 'LIN-M', quantity: 2 }
  const lines = ['3 items, shipping $0.00.', '2 × line 90011', '1 × line 90012', 'Restock the items: no.']
  test('names its order in the title and each item in a row, one the store no longer has included', () => {
    const detail = { rows: [order(9001), sold, { ref: 'Line 90012', quantity: 1, notFound: true as const }] }
    expect(cardTitle({ title: 'Refund $24.90 (USD) on order 9001', detail })).toBe(`Refund $24.90 (USD) on order ${name(3901)}`)
    expect(detailRows(detail)).toEqual([{ ref: name(3901), main: 'Alex Moore', amount: '$642.10' }, { ref: '', main: '2 × Linen shirt, M', sub: 'LIN-M' }, { ref: '', main: '1 × Line 90012 (not in the store now)' }])
  })
  test('its lines by number go only where a row names them', () => {
    expect(plainLines({ lines, detail: { rows: [order(9001), sold] } })).toEqual([lines[0], lines[2], lines[3]])
    expect(plainLines({ lines, detail: { rows: [], note: 'Not read.' } })).toEqual(lines)
    expect(plainLines({ lines })).toEqual(lines)
  })
  test('a line that says which items are cancelled or returned names them as the store does, and keeps the number of one it did not name', () => {
    const kinds = ['Not shipped, so cancelled: 2 × line 90011; 1 × line 90012.', 'Shipped, so counted as returned: 1 × line 90013.']
    const tote = { ref: 'Line 90013', product: 'Tote $& 3 × line 90012', quantity: 1 }
    expect(plainLines({ lines: kinds, detail: { rows: [order(9001), sold, tote] } })).toEqual([
      'Not shipped, so cancelled: 2 × Linen shirt, M; 1 × line 90012.', 'Shipped, so counted as returned: 1 × Tote $& 3 × line 90012.',
    ])
    expect(plainLines({ lines: kinds, detail: { rows: [], note: 'Not read.' } })).toEqual(kinds)
  })
})

describe('a product setting', () => {
  const variant = { ref: 'Variant 7041', product: 'Linen shirt, M', sku: 'LIN-M' }
  test('its row names the product with no count, and its title says the name instead of the id', () => {
    expect(detailRows({ rows: [variant] })).toEqual([{ ref: '', main: 'Linen shirt, M', sub: 'LIN-M' }])
    expect(rowView({ ref: 'Variant 7041', change: 'stop overselling' }, { rows: [variant] })).toEqual({ ref: 'Variant 7041', main: 'Linen shirt, M', sub: 'stop overselling' })
    expect(cardTitle({ title: 'Stop overselling variant 7041', detail: { rows: [variant] } })).toBe('Stop overselling Linen shirt, M')
    expect(cardTitle({ title: 'Pause selling product 5001', detail: { rows: [{ ref: 'Product 5001', product: 'Linen $& shirt' }] } })).toBe('Pause selling Linen $& shirt')
    expect(cardTitle({ title: 'Pause selling product 5001', detail: { rows: [{ ref: 'Product 5001', notFound: true }] } })).toBe('Pause selling product 5001')
  })
})

describe('a stock change reads by the store’s names', () => {
  const stock = { rows: [{ ref: 'Item 8001', product: 'Trail Rain Jacket, M', sku: 'P4-0038' }, { ref: 'Location 601', product: 'Main $1 warehouse' }] }
  const card = { title: 'Remove 2 units of stock from item 8001', lines: ['Location: 601', 'Reason: damaged'], detail: stock }

  test('its title and lines say the product, SKU and location, with no rows of their own', () => {
    expect(cardTitle(card)).toBe('Remove 2 units of stock from Trail Rain Jacket, M (P4-0038)')
    expect(plainLines(card)).toEqual(['Location: Main $1 warehouse', 'Reason: damaged'])
    expect(detailRows(stock)).toEqual([])
  })
  test('a batch row and a batch of one say them too', () => {
    expect(rowView({ ref: 'Item 8001', change: 'Location 601 · damaged', amount: '-2' }, stock)).toEqual({ ref: 'Trail Rain Jacket, M (P4-0038)', main: 'Main $1 warehouse · damaged', amount: '-2' })
    const batch = { itemCount: 1, firstDetails: [stock] } as unknown as Parameters<typeof cardTitle>[0]['batch']
    expect(cardTitle({ title: card.title, batch })).toBe(cardTitle(card))
  })
  test('what the store didn’t name stays its id', () => {
    const only = { rows: [stock.rows[1]!] }
    expect(cardTitle({ ...card, detail: only })).toBe(card.title)
    expect(plainLines({ lines: card.lines, detail: only })[0]).toBe('Location: Main $1 warehouse')
    expect(rowView({ ref: 'Item 8001', change: 'Location 601 · damaged' }, only)).toEqual({ ref: 'Item 8001', main: 'Main $1 warehouse · damaged' })
  })
  test('a refund names its restock location', () => {
    const detail = { rows: [{ ref: 'Order 1042', order: name(1042) }, { ref: 'Location 601', product: 'Main warehouse' }] }
    expect(plainLines({ lines: ['Restock the items: yes, at location 601.'], detail })).toEqual(['Restock the items: yes, at Main warehouse.'])
  })
  test('a return’s lines name its order and where its items go; a number further on, or one the store didn’t name, stays', () => {
    const detail = { rows: [{ ref: 'Order 7403', order: name(1001) }, { ref: 'Location 601', product: 'Shop location' }] }
    const lines = ['Order 7403. Its items are marked received and go back in stock at location 601.', 'Note on the return: see Order 7403']
    expect(plainLines({ lines, detail })).toEqual([`Order ${name(1001)}. Its items are marked received and go back in stock at Shop location.`, lines[1]])
    expect(plainLines({ lines, detail: { rows: [{ ref: 'Order 7403', notFound: true }] } })).toEqual(lines)
  })
})

describe('a price or collection change reads by the store’s names', () => {
  const rows = [{ ref: 'Product 5001', product: 'Linen shirt' }, { ref: 'Variant 7001', product: 'Linen shirt, M', sku: 'LIN-M' }, { ref: 'Variant 7002', product: 'Linen $& shirt, L' }]
  test('its title and lines say the names, with no rows that repeat them', () => {
    const card = { title: 'Change prices on product 5001', lines: ['Variant 7001: $40.00 → $32.00', 'Variant 7002: compare-at $50.00 → none'], detail: { rows } }
    expect(cardTitle(card)).toBe('Change prices on Linen shirt')
    expect(plainLines(card)).toEqual(['Linen shirt, M: $40.00 → $32.00', 'Linen $& shirt, L: compare-at $50.00 → none'])
    expect(detailRows(card.detail, card)).toEqual([])
  })
  test('one product of a batch leads with its name, then every price', () => {
    expect(rowView({ ref: 'Product 5001', change: 'Variant 7001: $40.00 → $32.00; Variant 7002: $40.00 → $30.00' }, { rows }))
      .toEqual({ ref: 'Linen shirt', main: 'Linen shirt, M: $40.00 → $32.00; Linen $& shirt, L: $40.00 → $30.00' })
  })
  test('a collection and its products; one the store no longer has keeps its id and says so', () => {
    const detail = { rows: [{ ref: 'Collection 301', product: 'Summer picks' }, { ref: 'Product 5001', product: 'Linen shirt' }, { ref: 'Product 5002', notFound: true as const }] }
    const card = { title: 'Add 2 products to collection 301', lines: ['Product 5001', 'Product 5002'], detail }
    expect(cardTitle(card)).toBe('Add 2 products to Summer picks')
    expect(plainLines(card)).toEqual(['Linen shirt', 'Product 5002'])
    expect(detailRows(detail, card)).toEqual([{ ref: '', main: 'Product 5002 (not in the store now)' }])
  })
  test('a product’s own words are never read as an id', () => {
    const card = { title: 'Change the text of product 5001', lines: ['Title now: Product 5001', 'New title: Linen shirt'], detail: { rows: rows.slice(0, 1) } }
    expect(plainLines(card)).toEqual(card.lines)
  })
})
