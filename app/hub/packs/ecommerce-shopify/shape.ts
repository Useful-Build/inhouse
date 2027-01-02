// Result shaping shared by the Shopify tools: money in minor units, instants, capped strings, enums, the shared zod
// pieces of the parsers, and the run wrapper that turns any data the parser or a mapper rejects into
// `upstream_unavailable`. Mappers throw MapError only; anything else is a bug and stays loud.
import { z } from 'zod'
import type { HubResult, Instant } from '../../index/contract'
import { err, ok } from '../../index/errors'
import type { ToolContext } from '../../registry/registry'
import { currencyDigits } from '../../../shared/currency-digits.ts'

export class MapError extends Error {}
/** An amount in finer steps than its currency has: well formed, so a caller may read it as not known. */
export class PrecisionError extends MapError {}

export function fail(why: string): never {
  throw new MapError(why)
}

/** Each tool's worst-case result JSON stays under this, well under the gateway's cap (MAX_RESULT_BYTES). */
export const RESULT_BUDGET_BYTES = 24 * 1024

export const GID = /^gid:\/\/shopify\/[A-Za-z]{1,32}\/[0-9]{1,20}$/
export const CURSOR = /^[A-Za-z0-9+/=_-]{1,512}$/
const ENUM = /^[A-Z_]{1,40}$/
const DECIMAL = /^(-?)(\d{1,20})(?:\.(\d{1,20}))?$/
const CURRENCY = /^[A-Z]{3}$/
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

// Parser pieces. Keys are exactly the documents' selections (fields.test.ts checks that).
export const zId = z.string().regex(GID)
export const zInt = z.number().int().min(-2147483648).max(2147483647)
export const zCount = z.number().int().min(0).max(2147483647)
export const zMoneyBag = z.object({ shopMoney: z.object({ amount: z.string(), currencyCode: z.string() }) })
export const zHasNext = z.object({ hasNextPage: z.boolean() })
export const zPage = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })

export type Money = { minor: number; currency: string }

/** Decimal string to minor units by string arithmetic (never floats), with the currency's ISO 4217 exponent. */
export function money(amount: string, currency: string): Money {
  if (!CURRENCY.test(currency)) fail('currency')
  const m = DECIMAL.exec(amount)
  if (!m) fail('amount')
  const exponent = currencyExponent(currency)
  // Shopify's Decimal prints at least one fraction digit ("1500.0" for JPY): extra digits are fine when they're zeros.
  let frac = m[3] ?? ''
  if (frac.length > exponent) {
    if (!/^0+$/.test(frac.slice(exponent))) throw new PrecisionError('amount precision')
    frac = frac.slice(0, exponent)
  }
  const digits = `${m[2]}${frac.padEnd(exponent, '0')}`
  const big = BigInt(digits) * (m[1] === '-' ? -1n : 1n)
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < -BigInt(Number.MAX_SAFE_INTEGER)) fail('amount range')
  const minor = Number(big)
  return { minor: minor === 0 ? 0 : minor, currency }
}

/** ISO 4217's minor digits (`shared/currency-digits.ts`, as the write side converts); a code it doesn't have fails. */
export function currencyExponent(currency: string): number {
  const e = currencyDigits(currency)
  if (e === undefined) fail('currency')
  return e
}

/** C1's instant: `iso` normalised through `new Date(ms).toISOString()`. */
export function instant(iso: string): Instant {
  if (!ISO_INSTANT.test(iso)) fail('instant')
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) fail('instant')
  return { iso: new Date(ms).toISOString(), ms }
}

export const nullableInstant = (iso: string | null): Instant | null => (iso === null ? null : instant(iso))

export function enumValue(v: string): string {
  if (!ENUM.test(v)) fail('enum')
  return v
}

export const nullableEnum = (v: string | null): string | null => (v === null ? null : enumValue(v))

/** Bytes this code point takes inside a JSON string (UTF-8, escapes counted). */
function jsonBytes(cp: number): number {
  if (cp === 0x22 || cp === 0x5c) return 2
  if (cp < 0x20) return cp === 0x08 || cp === 0x09 || cp === 0x0a || cp === 0x0c || cp === 0x0d ? 2 : 6
  if (cp < 0x80) return 1
  if (cp < 0x800) return 2
  if (cp >= 0xd800 && cp <= 0xdfff) return 6 // a lone surrogate, escaped by JSON.stringify
  if (cp < 0x10000) return 3
  return 4
}

/** Tracks whether any string in one result object was cut. */
export type Cut = { truncated: boolean }

/** At most `maxBytes` of JSON-encoded string content, cut at a code point boundary. */
export function cap(cut: Cut, s: string, maxBytes: number): string {
  let used = 0
  let end = 0
  for (const ch of s) {
    const b = jsonBytes(ch.codePointAt(0)!)
    if (used + b > maxBytes) {
      cut.truncated = true
      return s.slice(0, end)
    }
    used += b
    end += ch.length
  }
  return s
}

export const capNullable = (cut: Cut, s: string | null, maxBytes: number): string | null => (s === null ? null : cap(cut, s, maxBytes))

/** Whole tags only, up to the caps (`each` and `all` in JSON bytes): a tag cut short would be another tag. */
export function wholeTags(list: readonly string[], max: { count: number; each: number; all: number }): { tags: string[]; moreTags: boolean } {
  const tags: string[] = []
  let left = max.all
  for (const t of list) {
    const cut: Cut = { truncated: false }
    cap(cut, t, Math.min(max.each, left))
    if (cut.truncated || tags.length === max.count) return { tags, moreTags: true }
    tags.push(t)
    left -= new TextEncoder().encode(JSON.stringify(t)).byteLength + 1
  }
  return { tags, moreTags: false }
}

export const zFulfillments = z.array(z.object({ createdAt: z.string(), status: z.string() }))

/** When the order's first shipment that wasn't cancelled or failed was recorded; null when nothing has shipped. */
export function shippedAt(list: readonly { createdAt: string; status: string }[]): Instant | null {
  const sent = list.filter(f => enumValue(f.status) === 'SUCCESS').map(f => instant(f.createdAt))
  return sent.length === 0 ? null : sent.reduce((a, b) => (b.ms < a.ms ? b : a))
}

export const zInventoryPolicy = z.enum(['DENY', 'CONTINUE'])

/** A list must not be longer than requested: an upstream that sends more is malformed. */
export function within<T>(list: readonly T[], max: number): readonly T[] {
  if (list.length > max) fail('list longer than requested')
  return list
}

export function nextCursor(page: { hasNextPage: boolean; endCursor: string | null }): string | null {
  if (!page.hasNextPage) return null
  if (page.endCursor === null || !CURSOR.test(page.endCursor)) fail('cursor')
  return page.endCursor
}

/** Sends one document and maps its data. Client errors pass through as is; rejected data is upstream_unavailable. */
export async function runQuery<T>(
  ctx: ToolContext,
  document: string,
  variables: Record<string, unknown>,
  parser: z.ZodType<T>,
  map: (data: T) => unknown,
): Promise<HubResult<unknown>> {
  return shaped(await ctx.shopify.graphql(document, variables), parser, map)
}

/**
 * As `runQuery`, for one of the connector's own fixed reads (scope/protected-reads.ts): the SignIn writes the document
 * from `args`. A client that has no such reads (a stand-in that only reads documents) is `not_configured`.
 */
export async function runProtected<T>(ctx: ToolContext, name: string, args: unknown, parser: z.ZodType<T>, map: (data: T) => unknown): Promise<HubResult<unknown>> {
  if (!ctx.shopify.protectedRead) return err('not_configured')
  return shaped(await ctx.shopify.protectedRead(name, args), parser, map)
}

function shaped<T>(r: HubResult<{ data: unknown }>, parser: z.ZodType<T>, map: (data: T) => unknown): HubResult<unknown> {
  if (!r.ok) return r
  const parsed = parser.safeParse((r.value as { data?: unknown } | undefined)?.data)
  if (!parsed.success) return err('upstream_unavailable')
  try {
    return ok(map(parsed.data))
  } catch (e) {
    if (e instanceof MapError) return err('upstream_unavailable')
    throw e
  }
}

// Input pieces shared by the tools (all convertible by z.toJSONSchema).
export const SKU = /^[\x21-\x7E][\x20-\x7E]{0,63}$/
export const zSku = z.string().regex(SKU)
export const zCursor = z.string().regex(CURSOR)
/** Years 0001 to 9999 once in UTC: the range a search query and C1's `iso` can hold. */
export const zInstantInput = z.iso.datetime({ offset: true }).refine(s => {
  const ms = Date.parse(s)
  if (!Number.isFinite(ms)) return false
  const year = new Date(ms).getUTCFullYear()
  return year >= 1 && year <= 9999
}, 'instant out of range')
