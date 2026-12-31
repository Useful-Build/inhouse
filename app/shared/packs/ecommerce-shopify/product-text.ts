// The rules both ends hold a product's new words to (the server before a card, the hub before a send). No npm packages:
// the hub bundles this.

/** The most characters of each part, in UTF-16 units. Shopify's own cap on a title is 255. */
export const PRODUCT_TEXT_MAX = { title: 255, seoTitle: 255, seoDescription: 500, descriptionHtml: 10_000 } as const
/** Shopify's caps: 250 tags on a product, 255 characters in one. */
export const PRODUCT_TAGS_MAX = { count: 250, chars: 255 } as const

const NAME = '(?:p|br|strong|b|em|i|u|s|span|div|h[1-6]|ul|ol|li|a|img|table|thead|tbody|tfoot|tr|td|th|blockquote|hr|sub|sup|small|figure|figcaption)'
const PLAIN = `(?:title|alt|class|target|rel|width|height|colspan|rowspan)\\s*=\\s*(?:"[^"<>]*"|'[^'<>]*')`
// An address is an ordinary web, mail or phone link or a path of the shop's own; no character reference inside it, so a
// script address can't hide behind one.
const ADDRESS = `(?:href|src)\\s*=\\s*(?:"(?:https?:\\/\\/|mailto:|tel:|\\/|#)(?:[^"<>&]|&amp;)*"|'(?:https?:\\/\\/|mailto:|tel:|\\/|#)(?:[^'<>&]|&amp;)*')`
const PLAIN_TAG = new RegExp(`^<(?:\\/${NAME}\\s*|${NAME}(?:\\s+(?:${PLAIN}|${ADDRESS}))*\\s*\\/?)>$`, 'i')
/** Everything a browser could read as a tag: a `<` before a letter, `/`, `!` or `?`. */
const TAG = /<(?=[a-z/!?])[^>]*>?/gi
const CODE = /<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi

/**
 * The first piece of `to` that could run code, frame another page or restyle the shop and isn't in `from` word for word;
 * null when there is none. Ordinary formatting, pictures and links may be added; whatever the description already had may stay.
 */
export function newMarkup(from: string, to: string): string | null {
  for (const [code] of to.matchAll(CODE)) if (!from.includes(code)) return code
  for (const [tag] of to.matchAll(TAG)) {
    if (PLAIN_TAG.test(tag)) continue
    // A tag with no end, or a kept one with a `>` inside a quoted value (it ends early here): what follows it is unread.
    if (!from.includes(tag) || !tag.endsWith('>') || (tag.match(/["']/g) ?? []).length % 2 !== 0) return tag
  }
  return null
}

/** Whether `to` holds a control or invisible character `from` doesn't (joiners are part of ordinary words and emoji). */
export function newHiddenCharacter(from: string, to: string, lines: boolean): boolean {
  for (const ch of to) {
    if (!/[\p{Cc}\p{Cf}]/u.test(ch) || ch === '\u200c' || ch === '\u200d' || (lines && /[\n\r\t]/.test(ch))) continue
    if (!from.includes(ch)) return true
  }
  return false
}

/** Shopify may hand a description back with its white space laid out anew. */
export const sameHtml = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()

/** Tags are a set: Shopify sorts them, and case doesn't make a new one. */
export const sameTags = (a: readonly string[], b: readonly string[]): boolean => {
  const key = (t: readonly string[]) => [...new Set(t.map(x => x.toLowerCase()))].sort().join('\n')
  return key(a) === key(b)
}
