// A purchase order as the spreadsheet a person sends: its number, supplier and dates, then a row for each product and the
// total. Text goes in as text cells, so a product's name is never read as a formula.
import { utils, write } from 'xlsx'
import { currencyDigits } from '../../shared/currency-digits.ts'
import { orderTotal } from '../outbox/operations/purchase-order-create.ts'
import type { PurchaseOrderArgs } from '../outbox/operations/purchase-order-create.ts'

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** "PO-7 Kestrel Supply.xlsx": the supplier without what a file name can't hold. */
export const orderFileName = (name: string, supplier: string): string =>
  `${name} ${[...supplier.replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ').replace(/\s+/g, ' ')].slice(0, 60).join('').trim()}`.trim() + '.xlsx'

const dateFormat = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
const longDate = (day: string) => dateFormat.format(Date.parse(`${day}T00:00:00Z`))

export function orderFile(name: string, order: PurchaseOrderArgs, orderedOn: string): Uint8Array<ArrayBuffer> {
  const digits = currencyDigits(order.currency)
  if (digits === undefined) throw new Error(`purchase order: no minor digits for ${order.currency}`)
  const amount = (minor: number) => ({ t: 'n', v: minor / 10 ** digits, z: digits === 0 ? '#,##0' : `#,##0.${'0'.repeat(digits)}` })
  const units = (n: number) => ({ t: 'n', v: n, z: '#,##0' })
  const sheet = utils.aoa_to_sheet([
    ['Purchase order', name],
    ['Supplier', order.supplier],
    ['Order date', longDate(orderedOn)],
    ['Expected', longDate(order.expectedOn)],
    [],
    ['SKU', 'Item', 'Units', `Each (${order.currency})`, `Cost (${order.currency})`],
    ...order.lines.map(l => [l.sku ?? '', l.title, units(l.quantity), amount(l.unitCost), amount(l.quantity * l.unitCost)]),
    ['', 'Total', units(order.lines.reduce((sum, l) => sum + l.quantity, 0)), '', amount(orderTotal(order))],
  ])
  sheet['!cols'] = [{ wch: 18 }, { wch: 44 }, { wch: 10 }, { wch: 14 }, { wch: 16 }]
  const book = utils.book_new()
  utils.book_append_sheet(book, sheet, name)
  return new Uint8Array(write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer)
}
