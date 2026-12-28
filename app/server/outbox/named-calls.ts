// What a connected tool's call does and how much it moves, in the words its approval card shows, by the reviewed manifest's
// word on the tool (shared/spend.ts `NamedCalls`). A name or a unit the review doesn't list is shown as it was sent, never
// worked out.
import { currencyDigits } from '../../shared/currency-digits.ts'
import { sentAs } from '../../shared/spend.ts'
import type { NamedCalls } from '../../shared/spend.ts'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The review's word on the call the arguments name, or undefined. The name is the model's, so only an own key counts. */
function named(words: Readonly<Record<string, string>>, name: unknown): string | undefined {
  return typeof name === 'string' && Object.hasOwn(words, name) ? words[name] : undefined
}

/** What the call does, or undefined when the review doesn't say. */
export const callDoes = (c: NamedCalls, args: Record<string, unknown>): string | undefined => named(c.does, args[c.by])

/**
 * A minor-unit amount as money. A call may leave the currency out (a refund takes its charge's), and then only the unit is
 * known: the words say what they count on. So do they when the charge decides it, as the currency is then only the model's word. Null for a currency whose decimals we don't know.
 */
function amountWords(c: NamedCalls, minor: number, currency: unknown, ofCharge: boolean): string | null {
  if (currency === undefined) return sentAs(`${(minor / 100).toFixed(2)} if the currency has cents`, minor)
  if (typeof currency !== 'string') return null
  const code = currency.toUpperCase()
  const digits = Object.hasOwn(c.digits, code) ? c.digits[code] : currencyDigits(code)
  if (digits === undefined) return null
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits })
  const words = money.format(minor / 10 ** digits)
  return sentAs(ofCharge ? `${words} if the charge is in ${code}` : words, minor)
}

/** The arguments as the card lists them: the amount the review knows the unit of said as money, all else as sent. Never what goes out. */
export function withMoneyWords(c: NamedCalls, args: Record<string, unknown>): Record<string, unknown> {
  const input = named(c.minor, args[c.by])
  const inputs = args[c.inside]
  if (input === undefined || !isObject(inputs) || !Object.hasOwn(inputs, input)) return args
  const minor = inputs[input]
  if (typeof minor !== 'number' || !Number.isSafeInteger(minor)) return args
  const words = amountWords(c, minor, inputs.currency, c.ofCharge.some(name => name === args[c.by]))
  return words === null ? args : { ...args, [c.inside]: { ...inputs, [input]: words } }
}
