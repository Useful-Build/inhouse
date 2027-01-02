// `shopify.discount.create` and `shopify.discount.end`: a percent-off code for the brand's connected Shopify store, and
// any code in it turned off. Both change what customers pay, so each is an exact approval (`customer`), never under a
// grant, and no customer is told. What a new code may give away is bounded three ways, each an Admin's to change on
// Shopify's page: the percent is the call's `units` (the ceiling's largest call), and the uses and the days it may last are
// brand settings (`t:discount_uses`, `t:discount_days`). All three are checked when the agent asks, again at the yes
// (`pastLimit`) and again at the send. A code always has an end and a limit on uses,
// and never combines with another discount.
// The store is read before a person is asked (`problem`), and again by the hub right before it sends
// (hub/packs/ecommerce-shopify/write/ops/discount.ts).
import { z } from 'zod'
import type { CardDiscountFacts } from '../../../../hub/index/contract.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'
import type { OperationEntry, ScopeOf } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { DISCOUNT_USES_MAX } from '../../../../shared/contract/settings-table.ts'
import { shopScope } from './shopify-order-tags.ts'

const DAY_MS = 86_400_000
const zInstant = z.iso.datetime({ offset: true })

export const DiscountCreateArgsSchema = z.strictObject({
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/),
  percentOff: z.int().min(1).max(100),
  /** Absent: it starts when it's approved. */
  startsAt: zInstant.optional(),
  endsAt: zInstant,
  /** How many orders may use it in all. */
  usageLimit: z.int().min(1).max(DISCOUNT_USES_MAX),
  /** Absent: once. */
  oncePerCustomer: z.boolean().optional(),
}).refine(a => a.startsAt === undefined || Date.parse(a.startsAt) < Date.parse(a.endsAt), { path: ['endsAt'], message: 'It ends after it starts' })
export type DiscountCreateArgs = z.infer<typeof DiscountCreateArgsSchema>
/** Any code a store may hold, on one line. */
export const DiscountEndArgsSchema = z.strictObject({ code: z.string().regex(/^[^\p{C}\p{Zl}\p{Zp}]{1,100}$/u).refine(c => c === c.trim(), 'No surrounding space') })
export type DiscountEndArgs = z.infer<typeof DiscountEndArgsSchema>

const NOTHING = 'so nothing was asked or sent.'
const n = (v: number) => v.toLocaleString('en-US')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "31 Jan 2027, 23:59 (UTC+01:00)": the day and time as they were written, with the offset that makes them exact. */
function whenWords(iso: string): string {
  const [, y, m, d, time, offset] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})[^Z+-]*(.+)$/.exec(iso) ?? []
  if (offset === undefined) throw new Error('discount: not an instant')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}, ${time} (UTC${/^(Z|[+-]00:00)$/.test(offset) ? '' : offset})`
}
const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')
const once = (a: DiscountCreateArgs) => a.oncePerCustomer ?? true
const onceWords = (a: DiscountCreateArgs) => (once(a) ? 'once per customer' : 'any number of times per customer')

type Limits = Pick<ResolveFacts, 'discounts' | 'nowMs'>
/** The limit these terms are past, or null. */
function createPast(a: DiscountCreateArgs, { discounts: most, nowMs }: Limits): { words: string; fix: string } | null {
  if (a.percentOff > most.percentMax) return { words: `A new discount code can take at most ${most.percentMax}% off`, fix: 'Propose a smaller percentOff' }
  if (a.usageLimit > most.usesMax) return { words: `A new discount code can be used at most ${n(most.usesMax)} times in all`, fix: 'Propose a lower usageLimit' }
  return Date.parse(a.endsAt) - nowMs > most.daysMax * DAY_MS ? { words: `A new discount code can end at most ${most.daysMax} days from now`, fix: 'Propose an earlier end' } : null
}

/** The same for a card that waited: its end may have passed meanwhile, and no limit an Admin raises brings it back. */
const waitedPast = (a: DiscountCreateArgs, now: Limits): { words: string; ask?: string } | null =>
  Date.parse(a.endsAt) <= now.nowMs ? { words: 'The end date of this code has passed', ask: 'Ask for it again with a later end.' } : createPast(a, now)

/** Shop, or why these terms are refused: an end that has passed, or past what an Admin allows. */
function createScope(a: DiscountCreateArgs, f: ResolveFacts): ScopeOf {
  if (Date.parse(a.endsAt) <= f.nowMs) return { refuse: 'invalid_args', detail: `That end date has passed, ${NOTHING} Ask the person when the code should end.` }
  const past = createPast(a, f)
  if (past !== null) return { refuse: 'over_limit', detail: `${past.words}, ${NOTHING} ${past.fix}, or tell the person an Admin can change that limit on Shopify’s page in Plugins > Connectors.` }
  return shopScope('shopify.discount.create', f)
}

const NO_PERMISSION = `Inhouse’s write app in Shopify lacks the write_discounts permission, ${NOTHING} Tell the person an Admin needs to add it to that app in Shopify and approve it for the store. Don’t try again until they say it’s done.`
type Existing = Extract<CardDiscountFacts, { uses: number }>
const existing = (f: CardFactsView): Existing | null => (f.discount !== undefined && 'uses' in f.discount ? f.discount : null)
const dayWords = (ms: number) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` }
const STATE_WORDS = { active: 'Active', scheduled: 'Scheduled', ended: 'Ended' } as const
/** "Used 214 of 1,000 times. Active, 10% off, ends 31 Jan 2027 (UTC)." */
const existingWords = (d: Existing) => [
  `Used ${n(d.uses)}${d.usageLimit === null ? '' : ` of ${n(d.usageLimit)}`} ${d.uses === 1 && d.usageLimit === null ? 'time' : 'times'}. ${STATE_WORDS[d.state]}`,
  ...(d.percent === null ? [] : [`${d.percent}% off`]),
  d.endsAtMs === null ? 'no end date' : `${d.state === 'ended' ? 'end date' : 'ends'} ${dayWords(d.endsAtMs)} (UTC)`,
].join(', ') + '.'

function createProblem(a: DiscountCreateArgs, f: CardFactsView): string | null {
  if (f.discount?.state === 'no_permission') return NO_PERMISSION
  const d = existing(f)
  return d === null ? null : `Shopify already has the code “${a.code}”, ${NOTHING} ${existingWords(d)} Tell the person, and propose another code only if they want one.`
}

function endProblem(a: DiscountEndArgs, f: CardFactsView): string | null {
  if (f.discount?.state === 'no_permission') return NO_PERMISSION
  if (f.discount?.state === 'missing') return `Shopify has no discount code “${a.code}”, ${NOTHING} Check it with discounts_search.`
  const d = existing(f)
  if (d?.state === 'ended') return `The code “${a.code}” has already ended in Shopify, ${NOTHING} There’s nothing left to do for it.`
  return d?.shared ? `The code “${a.code}” is one of several on the same discount, and Shopify can only end them all together, ${NOTHING} Tell the person: it has to be done in Shopify.` : null
}

const UNREAD_NOTE = 'Shopify couldn’t be asked about this code. It’s checked again before anything is sent.'

const discount = {
  connector: 'shopify',
  records: () => 1,
  facts: (a: { code: string }) => ({ orderIds: [], variantIds: [], discountCode: a.code }),
  effects: { money: false, customer: true, destructive: false, access: false, unreviewed: false },
  customerNotTold: true,
  memberMay: true,
  idempotent: false,
  coalesces: false,
  unreadNote: UNREAD_NOTE,
} as const

export const shopifyDiscountCreate: OperationEntry<DiscountCreateArgs> & { key: 'shopify.discount.create' } = {
  ...discount,
  key: 'shopify.discount.create',
  tool: 'shopify_discount_create',
  description: 'Create one discount code in the connected Shopify store: a whole percent off everything, for every customer. It always needs an end (endsAt) and a limit on uses in all (usageLimit): ask the person when they didn\'t say. Give both dates as instants with the brand\'s UTC offset; without startsAt it starts when it\'s approved. Each customer can use it once, unless oncePerCustomer is false. It never combines with other discounts. An Admin sets the most it may give: 50 percent, 1,000 uses and 90 days unless they changed it. No customer is told about it. Refused when the store already has the code. End one with shopify_discount_end. A person approves every one exactly.',
  promptWords: 'create a percent-off discount code in the Shopify store, with an end date and a limit on uses',
  pageLine: 'Make a percent-off code in Shopify that always has an end date and a limit on uses. No customer is told.',
  args: DiscountCreateArgsSchema,
  scope: createScope,
  pastLimit: waitedPast,
  units: a => a.percentOff,
  unitsLabel: 'percent',
  itemLine: (a, f) => `Discount code “${a.code}”${at(f)}: ${a.percentOff}% off everything; starts ${a.startsAt === undefined ? 'when approved' : whenWords(a.startsAt)}; ends ${whenWords(a.endsAt)}; at most ${n(a.usageLimit)} uses in all, ${onceWords(a)}; doesn’t combine with other discounts`,
  itemRow: a => ({ ref: `Code ${a.code}`, change: `create, ${a.percentOff}% off` }),
  detail: (a, f) => (f.discount?.state === 'missing' ? { rows: [], note: `Shopify has no code “${a.code}” yet.` } : null),
  problem: createProblem,
  reversible: true,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 50 } },
  card: a => ({
    title: `Create discount code “${a.code}”, ${a.percentOff}% off`,
    lines: [
      `${a.percentOff}% off everything in the store, for any customer with the code.`,
      a.startsAt === undefined ? 'Starts when it’s approved.' : `Starts ${whenWords(a.startsAt)}.`,
      `Ends ${whenWords(a.endsAt)}.`,
      `At most ${n(a.usageLimit)} ${a.usageLimit === 1 ? 'use' : 'uses'} in all, ${onceWords(a)}.`,
      'It doesn’t combine with other discounts.',
      'No customer is told.',
    ],
  }),
}

export const shopifyDiscountEnd: OperationEntry<DiscountEndArgs> & { key: 'shopify.discount.end' } = {
  ...discount,
  key: 'shopify.discount.end',
  tool: 'shopify_discount_end',
  description: 'End one discount code in the connected Shopify store now, active or scheduled, whoever made it. It stops working at checkout; orders already placed keep their discount, and it can be turned on again in Shopify. No customer is told. Refused when the store has no such code, it has already ended or it shares its discount with other codes. The code comes from discounts_search. A person approves every one exactly, with its uses on the card.',
  promptWords: 'end a discount code in the Shopify store',
  pageLine: 'Stop a discount code in Shopify from working. Orders already placed keep their discount. No customer is told.',
  args: DiscountEndArgsSchema,
  scope: (_a, f) => shopScope('shopify.discount.end', f),
  units: () => 1,
  unitsLabel: 'discount codes',
  itemLine: (a, f) => `Discount code “${a.code}”${at(f)}: end now`,
  itemRow: a => ({ ref: `Code ${a.code}`, change: 'end now' }),
  detail: (_a, f) => { const d = existing(f); return d === null ? null : { rows: [], note: existingWords(d) } },
  problem: endProblem,
  // Shopify can turn it on again; Inhouse can't.
  reversible: false,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
  card: a => ({
    title: `End discount code “${a.code}”`,
    lines: ['It stops working at checkout. Orders already placed keep their discount.', 'It can be turned on again in Shopify.', 'No customer is told.'],
  }),
}
