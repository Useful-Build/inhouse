// A connected tool's call that spends: the brand's balance at the service it reaches (credits, a rented machine), or real
// money (a payment, a transfer, an order that is charged). Which
// tools spend is the reviewed manifest's word (hub/connectors/mcp/manifests/types.ts `spends`), plus one rule for every
// other tool: a call that carries a quote's ref spends what was quoted. Such a call always asks, whatever level its tool
// has. Shared by the hub, the product Worker, the card and the demo, so each reads a call the same way.

/** What a spending tool makes, for its card's title. `other`: anything else (an upscale, a rented machine, a purchase). */
export const SPEND_MAKES = ['image', 'video', 'audio', 'other'] as const
export type SpendMakes = (typeof SPEND_MAKES)[number]

/**
 * The hub's word on a tool that spends. `quotedBy`: the read, by the name the agent calls, whose answer prices its call.
 * `money`: it moves real money, not credits. A field of its own and never a `makes` value: the hub and the product deploy
 * minutes apart, and a value the older one doesn't know would have it refuse the whole tool list. `billed`, beside `money`:
 * it moves nothing itself, but the service bills the account for running it, so its card says that instead. `maybe`: the
 * call spends nothing by itself but can lead to spending (a saved automation that then runs), so its card says "may spend".
 */
export type ToolSpend = { makes: SpendMakes; quotedBy?: string; money?: true; billed?: true; maybe?: true }

/**
 * How long a quoted price is shown as the price. The services give no expiry with a quote, so this is ours: time for a
 * person to answer "0.15 credits, shall I?", and short enough that a price list rarely moves inside it.
 */
export const QUOTE_FRESH_MS = 10 * 60_000

/** A quote's ref as Higgsfield writes it: `quote:` and an opaque id. */
export const QUOTE_REF = /^quote:[A-Za-z0-9_-]{6,200}$/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A value, or what the JSON object or list written in a string holds: a caller may send `params` either way. */
function read(v: unknown): unknown {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v
  try { return JSON.parse(v) as unknown } catch { return v }
}

/** Past this depth a call counts as carrying a quote: it asks, rather than being read part way. */
const DEPTH_MAX = 24

/** Whether a call names a quote anywhere in its arguments: then it spends, on whatever tool it is. */
export function carriesQuote(value: unknown, depth = 0): boolean {
  if (depth > DEPTH_MAX) return true
  const v = read(value)
  if (typeof v === 'string') return QUOTE_REF.test(v.trim())
  if (Array.isArray(v)) return v.some(x => carriesQuote(x, depth + 1))
  return isObject(v) && Object.values(v).some(x => carriesQuote(x, depth + 1))
}

/** A generate or quote call's `params`, sent as an object or as that object's JSON; null for a call without them. */
export function callParams(args: Record<string, unknown>): Record<string, unknown> | null {
  const p = read(args.params)
  return isObject(p) ? p : null
}

/** The names a vendor's write tool gives its "the person agreed" switch, which our server turns on for a call that makes a card. */
export const CONSENT_KEYS: readonly string[] = ['confirm', 'confirmed']

/**
 * The quote a call stands for, only when it is exactly that quote: `params` holds `ref` and nothing else (a key beside it
 * replaces the quoted one, so the price would be another call's), and beside `params` sit only the tool's free-text
 * `context` and its consent switch, on. Null for any other call.
 */
export function soleQuoteRef(args: Record<string, unknown>): string | null {
  if (Object.entries(args).some(([k, v]) => k !== 'params' && k !== 'context' && !(CONSENT_KEYS.includes(k) && v === true))) return null
  const p = callParams(args)
  if (p === null || Object.keys(p).length !== 1 || typeof p.ref !== 'string') return null
  return QUOTE_REF.test(p.ref) ? p.ref : null
}

/** An amount of credits as a person reads it: at most 4 decimals, no trailing zeros. */
export const creditAmount = (n: number): string => String(Math.round(n * 10_000) / 10_000)
/** "0.15 credits", "1 credit". */
export const creditsText = (n: number): string => `${creditAmount(n)} ${creditAmount(n) === '1' ? 'credit' : 'credits'}`

const NOUN: Readonly<Record<Exclude<SpendMakes, 'other'>, { one: string; many: string }>> = {
  image: { one: 'image', many: 'images' }, video: { one: 'video', many: 'videos' }, audio: { one: 'audio clip', many: 'audio clips' },
}

/**
 * The card's title: "Generate 1 image for 0.15 credits" with a price, "Generate 1 image in Higgsfield" without one. Null
 * for a tool that makes something else: its card keeps the title made from the tool's own name.
 */
export function spendTitle(s: { makes: SpendMakes; count?: number }, say: { tool: string } | { credits: number }): string | null {
  if (s.makes === 'other') return null
  const { one, many } = NOUN[s.makes]
  const thing = s.count === undefined ? many : `${s.count} ${s.count === 1 ? one : many}`
  return `Generate ${thing} ${'credits' in say ? `for ${creditsText(say.credits)}` : `in ${say.tool}`}`
}

/** Whether this call of a tool spends: the review names the tool, or the call carries a quote. */
export const callSpends = (tool: { spends?: ToolSpend }, args: Record<string, unknown>): boolean => tool.spends !== undefined || carriesQuote(args)

/** An amount said as money beside the number that goes out: "$1.00 (sent as 100)". */
export const sentAs = (money: string, minor: number): string => `${money} (sent as ${minor})`
/** Whether a card's value, as its line writes it, is one `sentAs` wrote. */
export const SENT_AS = / \(sent as -?\d+\)"$/

/**
 * A connected tool that takes many kinds of call (Stripe's one write tool makes a refund, a price, a coupon) and names the
 * one it makes in an argument, by its reviewed manifest (hub/connectors/mcp/manifests/types.ts `calls`): what each does and
 * which input is money in the currency's smallest unit, for the approval card's words (server/outbox/named-calls.ts).
 */
export type NamedCalls = {
  /** The argument that names the call, and the one that holds its inputs. */
  by: string
  inside: string
  /** By that name: what the call does, in our words ("Refund"). */
  does: Record<string, string>
  /** By that name: the input that is a whole number of the currency's smallest unit. */
  minor: Record<string, string>
  /** The names whose money is in the currency of the charge they act on (a refund), whatever currency the call names. */
  ofCharge: string[]
  /** Where the service counts a currency's decimals differently from ISO 4217. */
  digits: Record<string, number>
}
