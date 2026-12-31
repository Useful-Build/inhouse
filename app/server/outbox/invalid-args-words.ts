// What the agent reads when its arguments fail an operation's schema (S-46). One import only, the connected-tool caps
// (shared/mcp-args-guard.ts, itself free of imports): `server/permissions/resolve.ts` uses this file, and the Node-side
// type project reaches that file, so nothing here may pull in the store's Worker types.
import { MCP_ARGS_CAPS } from '../../shared/mcp-args-guard.ts'
/** The part of a zod issue `invalidArgsText` reads: the field, the kind of problem and the rule's own numbers. */
type ArgsIssue = { code: string; path: readonly PropertyKey[]; message: string; expected?: unknown; origin?: unknown; maximum?: unknown; minimum?: unknown; values?: unknown }

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/
const KIND_WORDS: Readonly<Record<string, string>> = { string: 'text', number: 'a number', int: 'a whole number', boolean: 'yes or no', array: 'a list', object: 'a group of fields' }

/** The fields that hold a record: every name under one is the model's own (the connected-tool call's arguments, a fix step's). */
export const RECORD_FIELDS: ReadonlySet<string> = new Set(['arguments', 'args'])

/** A field as the agent sent it: `lines[0].quantity`. A name the schema doesn't own (one the model made up) never gets echoed. */
const fieldOf = (path: readonly PropertyKey[]): string => {
  if (path.length === 0) return 'the whole request'
  const record = path.findIndex(k => typeof k === 'string' && RECORD_FIELDS.has(k))
  return path.map((k, i) => {
    if (typeof k === 'number') return `[${k}]`
    const own = typeof k === 'string' && FIELD_NAME.test(k) && (record === -1 || i <= record)
    return own ? `${i === 0 ? '' : '.'}${k}` : '.(a field)'
  }).join('')
}

const limitWords = (i: ArgsIssue, field: string): string => {
  const n = i.code === 'too_big' ? i.maximum : i.minimum
  const num = typeof n === 'number' || typeof n === 'bigint' ? String(n) : null
  const big = i.code === 'too_big'
  if (i.origin === 'string') {
    if (!big && num === '1') return `${field} can’t be empty`
    return num === null ? `${field} is the wrong length` : `${field} must be ${big ? 'at most' : 'at least'} ${num} characters`
  }
  if (i.origin === 'array' || i.origin === 'set') {
    if (!big && num === '1') return `${field} needs at least one item`
    return num === null ? `${field} has the wrong number of items` : `${field} must have ${big ? 'at most' : 'at least'} ${num} items`
  }
  return num === null ? `${field} is ${big ? 'too large' : 'too small'}` : `${field} must be ${big ? 'at most' : 'at least'} ${num}`
}

/**
 * The words for each custom message a schema may send the agent, whether the message is a code or already a sentence.
 * Any other message reads as plain `isn’t valid`: one built from the input must never be echoed.
 */
const CUSTOM_WORDS: Readonly<Record<string, string>> = {
  over_bytes: `is over ${MCP_ARGS_CAPS.bytes / 1024} KB, the most a connected tool call may carry`,
  over_levels: `nests more than ${MCP_ARGS_CAPS.levels} levels deep, the most a connected tool call may carry`,
  over_values: `holds more than ${MCP_ARGS_CAPS.values} values, the most a connected tool call may carry`,
  over_key_bytes: `has a field name over ${MCP_ARGS_CAPS.keyBytes} bytes, the longest a connected tool call's field name may be`,
  over_card_bytes: `would make an approval card over ${MCP_ARGS_CAPS.cardBytes / 1024} KB (each value's line repeats the field names above it)`,
  reserved_keys: 'uses a field name (__proto__, constructor or prototype) that can’t be passed on safely',
  direction_chars: 'holds a text-direction character, which could make the approval card read differently from what is sent',
  tag_chars: 'holds an invisible Unicode tag character, which can hide text the approval card wouldn’t show',
  format_chars: 'holds an invisible formatting character (such as a zero-width space or a soft hyphen); joiners are fine',
  broken_text: 'holds half of a character (a lone surrogate, often a cut emoji)',
  control_chars: 'holds a control character (other than a line break or a tab) or a line or paragraph separator',
  stacked_marks: 'holds 8 or more combining marks in a row, which pile up over the text around them',
  joiner_in_name: 'has a field name with a joiner character or an emoji style selector in it; they’re fine in values, never in names',
  too_long: 'is too long for Slack',
  empty: 'has nothing to post once it’s cleaned up',
  'Each product once': 'isn’t valid: each product once',
  'The total is too large': 'isn’t valid: the total is too large',
  'No surrounding space': 'isn’t valid: no surrounding space',
  'Each tag once': 'isn’t valid: each tag once',
  'Each order once': 'isn’t valid: each order once',
  'Each variant once': 'isn’t valid: each variant once',
  'Each line once': 'isn’t valid: each line once',
  'Not a currency': 'isn’t valid: not a currency',
  'Not a link': 'isn’t valid: not a link',
  'Refund at least one line or the shipping': 'isn’t valid: refund at least one line or the shipping',
  'Nothing to restock': 'isn’t valid: nothing to restock',
  'It ends after it starts': 'isn’t valid: it ends after it starts',
  'Each line says restockAs with a restock, and only then': 'isn’t valid: each line says restockAs with a restock, and only then',
  'Nothing changes': 'changes nothing: from and to are the same',
  'Name the price or the compare-at price to change': 'isn’t valid: name the price or the compare-at price to change',
  'At most 100 products and variants in one call': 'isn’t valid: at most 100 products and variants in one call',
  'Name at least one part to change': 'isn’t valid: name at least one part to change',
  'A title, with no space around it': 'isn’t valid: a title, with no space around it',
  'No control or invisible characters': 'isn’t valid: no control or invisible characters',
  'No comma, surrounding space or invisible character in a tag': 'isn’t valid: no comma, surrounding space or invisible character in a tag',
  'Add only plain formatting, links and pictures: no scripts, styles, frames or forms the description doesn’t already have': 'isn’t valid: add only plain formatting, links and pictures, no scripts, styles, frames or forms the description doesn’t already have',
}

/** One failed field in plain words. Only server-written parts (schema keys, limits, allowed values): never the model's own text. */
function issueWords(i: ArgsIssue): string {
  const field = fieldOf(i.path)
  switch (i.code) {
    case 'invalid_type': return `${field} is missing or isn’t ${KIND_WORDS[String(i.expected)] ?? 'the right kind of value'}`
    case 'too_big':
    case 'too_small': return limitWords(i, field)
    case 'invalid_value': {
      const ok = Array.isArray(i.values) && i.values.length <= 6 && i.values.every(v => typeof v === 'string' && v.length <= 30)
      return ok ? `${field} must be one of: ${(i.values as string[]).join(', ')}` : `${field} isn’t one of the allowed values`
    }
    case 'invalid_format': return `${field} isn’t in the right format`
    case 'unrecognized_keys': return `${field} has a field this action doesn’t take`
    case 'custom': return `${field} ${Object.hasOwn(CUSTOM_WORDS, i.message) ? CUSTOM_WORDS[i.message] : 'isn’t valid'}`
    default: return `${field} isn’t valid`
  }
}

/**
 * What the agent reads when its arguments fail the operation's schema: the fields and the rule each broke, so it can fix
 * them and propose again. At most three are named. A nothing-was-sent sentence stays, as on every outbox refusal.
 */
export function invalidArgsText(issues: readonly ArgsIssue[]): string {
  const named = issues.slice(0, 3).map(issueWords)
  const more = issues.length - named.length
  const list = `${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`
  return `The details of that action aren’t valid (${list}), so nothing was asked or sent. Fix ${issues.length === 1 ? 'it' : 'them'} and propose the action again.`
}
