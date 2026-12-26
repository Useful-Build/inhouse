// A stock change's item and location by the store's names, where the server's own words put their ids. The words stay
// ids in storage, since the agent reads them back; a person reads the names, held in the card's detail rows.
import type { ActionDetail, ActionDetailRow } from './contract/actions.ts'

/** A row that names a stock change's item or location, not an order, a line or a product setting. */
export const isStockRow = (r: ActionDetailRow): boolean => /^(Item|Location) \d+$/.test(r.ref)

/** `text` with "item 8001" and "location 601" read by name, wherever a row has one. Everything else is left as it is. */
export function withStockNames(text: string, detail: ActionDetail | null | undefined): string {
  const names = new Map((detail?.rows ?? []).filter(isStockRow).flatMap(r => (r.product === undefined ? [] : [[r.ref, r.sku === undefined ? r.product : `${r.product} (${r.sku})`] as const])))
  // Functions, so a "$" in a store's name is said as it is, never read as a replacement pattern.
  return text
    .replace(/\b[Ii]tem (\d+)\b/g, (own, id: string) => names.get(`Item ${id}`) ?? own)
    .replace(/\bat location (\d+)\b/g, (own, id: string) => { const n = names.get(`Location ${id}`); return n === undefined ? own : `at ${n}` })
    .replace(/^Location(:?) (\d+)\b/, (own, colon: string, id: string) => { const n = names.get(`Location ${id}`); return n === undefined ? own : colon === '' ? n : `Location: ${n}` })
}
