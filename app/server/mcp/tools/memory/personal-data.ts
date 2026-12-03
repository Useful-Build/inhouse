// What memory refuses or holds for admin approval (p3-design section 10, S-31): customer personal data.
// - Card numbers (13 to 19 digits passing Luhn, never starting with `+`) are always refused, for both person and brand facts.
// - Emails, phone numbers (9 to 12 digits without `+`, 9 to 15 formatted digits with `00`, or 7 to 15 digits with leading `+`;
//   common ISO and European/US dates are blanked out first), and street addresses / UK postcodes are refused for person
//   facts and always wait for an admin's OK (with a contact-details note) for brand facts, whatever `m:ask` says.
// Card numbers are checked first so a brand fact holding both contact details and a card number is still refused.

export type PersonalDataKind = 'email' | 'card' | 'phone' | 'address'

/** Note shown on waiting brand facts that hold contact details (email, phone or street address). */
export const CONTACT_DETAILS_NOTE = "Has contact details. Approve only if they are the business's own."

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/
// A run of digits with only phone separators between them; common ISO and European/US dates are blanked out first.
const DIGIT_RUN = /\+?\d(?:[ .()-]{0,3}\d)+/g
const DATE = /(?<!\+)\b(?:\d{4}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.]\d{4}|(?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])[-/.]\d{4})\b/g
// A street address is a house number, then capitalised words, then a capitalised street word ("221B Baker Street"):
// case-sensitive, so ordinary facts that end in a lower-case "way", "place" or "close" ("Pack 2 items the same way")
// stay facts. A lower-case address gets through; brand facts still wait for an admin.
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

function isPhoneRun(run: string, digits: string): boolean {
  if (run.startsWith('+')) return digits.length >= 7 && digits.length <= 15
  if (run.startsWith('00') && /[^0-9]/.test(run)) return digits.length >= 9 && digits.length <= 15
  return digits.length >= 9 && digits.length <= 12
}

/** The highest-severity kind of personal data `text` holds (`card` checked first), or null. */
export function personalDataIn(text: string): PersonalDataKind | null {
  const runs = text.replace(DATE, ' ').match(DIGIT_RUN) ?? []
  const parsed = runs.map(run => ({ run, digits: run.replace(/\D/g, '') }))
  if (parsed.some(({ run, digits }) => !run.startsWith('+') && digits.length >= 13 && digits.length <= 19 && luhnValid(digits))) return 'card'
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
