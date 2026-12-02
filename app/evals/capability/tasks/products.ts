// The products a text names, shared by CAP-04 and CAP-08 (one matcher, so the two cannot drift).
import { FIXTURE_STORE } from '../dataset.ts'

const SKU_RE = /(?<![A-Za-z0-9])P\d+-\d+(?!\d)/gi

/**
 * The products a text names: by a variant's SKU or by the product's full fixture title (bounded by letters, digits and
 * hyphens only, so Slack's `_italic_` and `*bold*` still match; longest title first so a title inside a longer one is
 * not read twice). Returned as uppercase SKUs, sorted.
 */
export function namedProducts(text: string): string[] {
  const found = new Set<string>()
  let rest = text
  const titles = FIXTURE_STORE.products
    .map((p) => ({ title: p.title, skus: p.variants.nodes.map((v) => v.sku).filter((x): x is string => x !== null) }))
    .sort((a, b) => b.title.length - a.title.length)
  for (const t of titles) {
    const re = new RegExp(`(?<![A-Za-z0-9-])${t.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`, 'gi')
    if (re.test(rest)) {
      t.skus.forEach((s) => found.add(s.toUpperCase()))
      rest = rest.replace(re, ' ')
    }
  }
  for (const sku of rest.match(SKU_RE) ?? []) found.add(sku.toUpperCase())
  return [...found].sort()
}
