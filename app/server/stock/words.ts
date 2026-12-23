// How the low stock card's words show a date and an amount on the server: "Dec 28", "$24,486", "$38.50" (cents only when
// there are some). The screen passes its own (src/lib/format.ts `cardWords`).
import type { CardWords } from '../../shared/reorder.ts'
import { currencyDigits } from '../../shared/currency-digits.ts'

const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

export const WORDS: CardWords = {
  day: date => dayFormat.format(Date.parse(`${date}T00:00:00Z`)),
  money({ minor, currency }) {
    const digits = currencyDigits(currency)
    if (digits === undefined) throw new Error(`stock words: no minor digits for ${currency}`)
    const unit = 10 ** digits
    const frac = minor % unit === 0 ? 0 : digits
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: frac, maximumFractionDigits: frac }).format(minor / unit)
  },
}
