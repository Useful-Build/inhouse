// What memory refuses or holds for admin approval: customer personal data.
// - Card numbers (13 to 19 digits with a card-network prefix (3 to 6, or 2221 to 2720) passing Luhn, across the whole
//   run or the leading groups of a space- or hyphen-separated card layout; `+` and `00` runs are skipped only when 15
//   digits or fewer, and compact 13-digit valid EAN-13 barcodes are exempted) are always refused, for both person and
//   brand facts.
// - Emails, phone numbers (9 to 12 digits without `+`, 9 to 15 digits starting with `00` unless valid EAN-13, or 7 to
//   15 digits with leading `+`; common ISO and European/US dates with years 1900-2099 not touching more digits are
//   blanked out first), and street addresses / UK postcodes are refused for person facts and always wait for an admin's
//   OK (with a contact-details note) for brand facts, whatever `m:ask` says.
// Card numbers are checked first so a brand fact holding both contact details and a card number is still refused.

export type PersonalDataKind = 'email' | 'card' | 'phone' | 'address'

/** Note shown on waiting brand facts that hold contact details (email, phone or street address). */
export const CONTACT_DETAILS_NOTE = "Has contact details. Approve only if they are the business's own."

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/
// A run of digits with only phone separators between them; common ISO and European/US dates (years 1900-2099, not
// touching further digits through separators) are blanked out first.
const DIGIT_RUN = /\+?\d(?:[ .()-]{0,3}\d)+/g
const YEAR = '(?:19|20)\\d{2}'
const MONTH = '(?:0?[1-9]|1[0-2])'
const DAY = '(?:0?[1-9]|[12]\\d|3[01])'
const DATE = new RegExp(
  String.raw`(?<![+\d])(?<!\d[-/.])(?:${YEAR}[-/.]${MONTH}[-/.]${DAY}|${DAY}[-/.]${MONTH}[-/.]${YEAR}|${MONTH}[-/.]${DAY}[-/.]${YEAR})(?![-/.]\d)(?!\d)`,
  'g',
)
// A street address is a house number, then capitalised words, then a capitalised street word ("221B Baker Street"):
// case-sensitive, so ordinary facts that end in a lower-case "way", "place" or "close" ("Pack 2 items the same way")
// stay facts. A lower-case address gets through, and a brand fact holding one is then treated like any other: an admin's
// own words count at once.
const STREET = /\b\d{1,6}[A-Za-z]?\s+(?:[A-Z][A-Za-z.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Square|Sq|Highway|Hwy|Parkway|Pkwy)\b/
// A UK postcode counts only where an address puts it, after a comma ("…, SW1A 1AA"): alone it reads like a size or a
// SKU ("Size M2 3XL runs small").
const POSTCODE_UK = /,\s*(?:[A-Z][a-z]+\s+)?[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/

/** Whether a non-empty string of ASCII digits passes the Luhn check (mod 10). */
export function luhnValid(digits: string): boolean {
  if (digits.length === 0 || /\D/.test(digits)) return false
  let sum = 0
  let dbl = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (dbl) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    dbl = !dbl
  }
  return sum % 10 === 0
}

/** Whether a 13-digit string has a valid EAN-13 check digit (weights 1 and 3, mod 10). */
export function ean13Valid(digits: string): boolean {
  if (digits.length !== 13 || /\D/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < 12; i++) sum += (digits.charCodeAt(i) - 48) * (i % 2 === 0 ? 1 : 3)
  return (10 - (sum % 10)) % 10 === digits.charCodeAt(12) - 48
}

const SPACE_OR_HYPHEN_RUN = /^\+?\d+(?:[ -]\d+)*$/

const isCompactEan13 = (run: string, digits: string): boolean =>
  run === digits && digits.length === 13 && ean13Valid(digits)

/** Extracts the leading card-shaped prefix (4-4-4-4, 4-6-5, 4-6-4, or one compact 13-19 digit group) from a space/hyphen run. */
function leadingCardDigits(run: string): string | null {
  if (!SPACE_OR_HYPHEN_RUN.test(run)) return null
  const [g0, g1, g2, g3] = run.match(/\d+/g) ?? []
  if (!g0) return null
  if (g0.length >= 13 && g0.length <= 19) return g0
  if (g1 && g2 && g3 && g0.length === 4 && g1.length === 4 && g2.length === 4 && g3.length === 4) {
    return g0 + g1 + g2 + g3
  }
  if (g1 && g2 && g0.length === 4 && g1.length === 6 && (g2.length === 5 || g2.length === 4)) {
    return g0 + g1 + g2
  }
  return null
}

/** A card network's prefix (leading zeros ignored): 3 to 6, or Mastercard's 2221 to 2720. Years, SKUs and tracking don't. */
const hasCardPrefix = (raw: string): boolean => {
  const d = raw.replace(/^0+/, '')
  const four = Number(d.slice(0, 4))
  return /^[3-6]/.test(d) || (four >= 2221 && four <= 2720)
}

function isCardRun(run: string, digits: string): boolean {
  // Leading `+` is skipped only for E.164 lengths (15 digits or fewer), except 15-digit Amex (`+34`/`+37`).
  const isPlusAmex = run.startsWith('+') && digits.length === 15 && (digits.startsWith('34') || digits.startsWith('37'))
  if (run.startsWith('+') && digits.length <= 15 && !isPlusAmex) return false
  // A `00` run of a phone's length (15 digits or fewer) is left to `isPhoneRun`; a longer one is still checked as a card.
  if (digits.startsWith('00') && digits.length <= 15) return false
  if (isCompactEan13(run, digits)) return false
  if (digits.length >= 13 && digits.length <= 19 && hasCardPrefix(digits) && luhnValid(digits)) return true
  const leading = leadingCardDigits(run)
  if (leading && hasCardPrefix(leading) && !(leading.length === 13 && ean13Valid(leading)) && luhnValid(leading)) return true
  return false
}

function isPhoneRun(run: string, digits: string): boolean {
  if (run.startsWith('+')) return digits.length >= 7 && digits.length <= 15
  if (digits.startsWith('00')) {
    if (isCompactEan13(run, digits)) return false
    return digits.length >= 9 && digits.length <= 15
  }
  return digits.length >= 9 && digits.length <= 12
}

/** The highest-severity kind of personal data `text` holds (`card` checked first), or null. */
export function personalDataIn(text: string): PersonalDataKind | null {
  const runs = text.replace(DATE, ' ').match(DIGIT_RUN) ?? []
  const parsed = runs.map(run => ({ run, digits: run.replace(/\D/g, '') }))
  if (parsed.some(({ run, digits }) => isCardRun(run, digits))) return 'card'
  if (EMAIL.test(text)) return 'email'
  if (parsed.some(({ run, digits }) => isPhoneRun(run, digits))) return 'phone'
  if (STREET.test(text) || POSTCODE_UK.test(text)) return 'address'
  return null
}

const WHAT: Record<PersonalDataKind, string> = {
  email: 'an email address',
  card: 'a card number',
  phone: 'a phone number',
  address: 'a street address',
}

/** What the agent reads when a save or an update is refused. */
export const personalDataRefusal = (kind: PersonalDataKind): string =>
  `Not saved: the text looks like it holds ${WHAT[kind]}. Memory never keeps customers' personal data (emails, phone ` +
  'numbers, card numbers, street addresses). Save the lasting rule without the detail, for example "Wholesale orders ' +
  'ship on Tuesdays", and keep the detail in the tool it came from.'
