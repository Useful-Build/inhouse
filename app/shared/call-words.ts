// A connected tool's call in plain words, made only from the tool's own name and the call's arguments (never the server's
// description, N44, and never a model): the card's title ("Create 14 catalog variants in Klaviyo") and its lead sentence
// ("Close ticket 5102 in Larkdesk. It notifies the customer."). Shared by the product Worker
// (server/outbox/operations/mcp-tool-call.ts, server/outbox/card.ts) and the demo (src/agent/mock-actions.ts), so the
// demo can only say what the product says. Every word the sentence takes from an argument is that argument's own value,
// so it can't promise what the call doesn't send.

/**
 * The longest title. The fallback always fits: "Use " + a hub name (50 at most, `HubToolNameSchema`) + " in " + a
 * connection's name (40 at most, `CONNECTION_NAME`) is 98.
 */
export const MCP_TITLE_MAX = 100

/** Words that start a tool's name as what it does: only then does a count go after it ("Create 14 ..."). */
const VERBS = new Set([
  'add', 'append', 'apply', 'archive', 'assign', 'attach', 'cancel', 'close', 'create', 'delete', 'disable',
  'edit', 'enable', 'import', 'insert', 'invite', 'mark', 'merge', 'move', 'patch', 'pause', 'post', 'publish', 'put',
  'refund', 'remove', 'rename', 'reopen', 'reply', 'resolve', 'restore', 'resume', 'schedule', 'send', 'set',
  'start', 'stop', 'submit', 'subscribe', 'tag', 'unpublish', 'unsubscribe', 'untag', 'update', 'upload', 'upsert', 'write',
])

/**
 * A server's tool name as words (`create_catalog_variants`, `createCatalogVariants` -> create catalog variants), lower
 * case but for short acronyms (`send_SMS` keeps "SMS"; a shouted `SEND_A_REPORT` reads "send a report"). Null when no
 * word has two letters: that isn't a name we can say.
 */
export function toolWords(name: string): string[] | null {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(w => w !== '')
    .map((w, i) => /^[A-Z][A-Z0-9]{1,4}$/.test(w) && !(i === 0 && VERBS.has(w.toLowerCase())) ? w : w.toLowerCase())
  return words.some(w => /[A-Za-z].*[A-Za-z]/.test(w)) ? words : null
}

/**
 * `toolWords` without a lead that only repeats the connection ("notion-fetch" on Notion is fetch), so a sentence that ends
 * in its name says it once. Only the whole name counts: a card is what a person approves, so "order_cancel" on an "Order
 * desk" keeps its "order".
 */
function wordsOn(name: string, connection: string): string[] | null {
  const words = toolWords(name)
  const own = toolWords(connection)?.map(w => w.toLowerCase())
  if (!words || !own || words.length <= own.length || own.some((w, i) => words[i]!.toLowerCase() !== w)) return words
  return words.slice(own.length)
}

/**
 * The most words, and the longest word, a name may have to be said as a title. Past them the name reads as the vendor's
 * prose ("this is a harmless read only lookup ...") in our voice, so the card keeps the old wording.
 */
const MAX_WORDS = 6
const MAX_WORD_LENGTH = 16

/** Words whose plural isn't a plain "s" or "es", or that read as plural already: no count is said for them. */
const NO_PLURAL = new Set(['people', 'data', 'children', 'person', 'child', 'index', 'series'])

/** A plain English plural of one word of letters, or null when the word isn't one we can make plural. */
function plural(word: string): string | null {
  if (/^[A-Z]+$/.test(word)) return word.endsWith('S') ? word : `${word}s`
  if (!/^[a-z]+$/.test(word)) return null
  if (NO_PLURAL.has(word) || /(ss|us|is)$/.test(word)) return null
  if (word.endsWith('s')) return word
  if (/(x|z|ch|sh)$/.test(word)) return `${word}es`
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`
  return `${word}s`
}

/**
 * How many of the thing the tool's name ends with (`noun`, as a plural) the call carries, when that's clear: exactly one
 * top-level argument is a list of at least 2 objects, and its name ends with the same thing (`variants` for
 * `create_catalog_variants`). A list of something else (`attachments` on `send_message`) says no count. Only the list's
 * length is read, never a value in it.
 */
function recordCount(args: Record<string, unknown>, noun: string): number | null {
  const lists = Object.entries(args).filter(([, v]) => Array.isArray(v) && v.length > 0 && v.every(x => x !== null && typeof x === 'object' && !Array.isArray(x)))
  if (lists.length !== 1) return null
  const [key, list] = lists[0] as [string, unknown[]]
  const last = toolWords(key)?.at(-1)?.toLowerCase()
  // The key says the noun already plural (`skus`) or singular (`variant`).
  const same = last !== undefined && (last === noun.toLowerCase() || plural(last)?.toLowerCase() === noun.toLowerCase())
  return list.length >= 2 && same ? list.length : null
}

/**
 * The title in plain words, or null when the name can't be said as words, is too long to read as a name, or the title
 * would run past the cap.
 */
export function plainTitle(name: string, connection: string, args: Record<string, unknown>): string | null {
  const words = wordsOn(name, connection)
  if (!words || words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) return null
  const many = words.length > 1 && VERBS.has(words[0]) ? plural(words[words.length - 1]) : null
  const n = many === null ? null : recordCount(args, many)
  const said = n === null || many === null ? words : [words[0], String(n), ...words.slice(1, -1), many]
  const phrase = said.join(' ')
  const title = `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} in ${connection}`
  return title.length <= MCP_TITLE_MAX ? title : null
}


/** A word read back as one thing: "campaigns" -> "campaign", "categories" -> "category"; a word that isn't plural stays. */
function singular(word: string): string {
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`
  if (/(ss|us|is)$/.test(word)) return word
  if (/(xes|zes|ches|shes|sses)$/.test(word)) return word.slice(0, -2)
  return word.endsWith('s') && word.length > 3 ? word.slice(0, -1) : word
}

/** "a" or "an", by the word's first letter. */
const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a')

const cap1 = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`

/** An argument's name as words, lower case (`ticket_id`, `ticketId` -> ticket id). */
const keyWords = (key: string): string[] => (toolWords(key) ?? []).map(w => w.toLowerCase())

/** An id as a person can read it beside its noun: a number, or a short token of letters, digits, `-` and `_`. */
function idOf(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v)
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(v) ? v : null
}

/** A name to say in quotes: one line, 1 to 60 characters, no quote marks of its own. */
function quotable(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t !== '' && t.length <= 60 && !/[\n\r\t“”"]/.test(t) ? t : null
}

/** Names whose value is what the new thing is called. */
const NAME_KEYS = new Set(['name', 'title', 'subject', 'label'])
/** Names whose value lists who a message goes to; one with "cc" or "bcc" in it adds to them. */
const RECIPIENT_KEYS = new Set(['to', 'recipients', 'recipient', 'emails'])
const isCopy = (w: string[]): boolean => w.includes('cc') || w.includes('bcc')
/** One entry of such a list that is surely one recipient: a string with nothing in it that could part two. */
const oneRecipient = (v: unknown): boolean => typeof v === 'string' && !/[,;\n]/.test(v)

/** The value of the one argument whose name reads as `words` exactly (`ticket_id` for [ticket, id]), or undefined. */
function argNamed(args: Record<string, unknown>, match: (w: string[]) => boolean): unknown {
  const hits = Object.entries(args).filter(([k]) => match(keyWords(k)))
  return hits.length === 1 ? hits[0]![1] : undefined
}

/** HTTP methods a generic request tool takes, as what each does in plain words. */
const METHOD_WORDS: Record<string, { one: string; many: string; none: string }> = {
  GET: { one: 'Read', many: 'Read', none: 'Read data' },
  POST: { one: 'Add to', many: 'Add to', none: 'Add something' },
  PUT: { one: 'Change', many: 'Change', none: 'Change something' },
  PATCH: { one: 'Change', many: 'Change', none: 'Change something' },
  DELETE: { one: 'Delete', many: 'Delete from', none: 'Delete something' },
}
const METHOD_KEYS = new Set(['method', 'http method', 'verb'])
const PATH_KEYS = new Set(['path', 'url', 'endpoint', 'route', 'uri'])
/** Path steps that say nothing of what is changed. */
const PATH_NOISE = new Set(['api', 'rest', 'actions', 'action', 'admin'])
/** A last path step a POST runs, though it isn't a verb we say ("POST /campaigns/12/triggers" sends the campaign): "Add to" would be wrong. */
const RUNS = new Set(['activate', 'activation', 'capture', 'charge', 'dispatch', 'execute', 'execution', 'launch', 'refund', 'run', 'send', 'trigger'])
/** An id in a path: digits, or letters and digits together (a uuid, `01HXY...`), or a template step (`{id}`, `:id`). */
const isId = (step: string): boolean => /^\d+$/.test(step) || /^(?=.*\d)[A-Za-z0-9_-]{6,}$/.test(step)
const isIdStep = (step: string): boolean => isId(step) || /^[{:<]/.test(step) || /^v\d+$/i.test(step)

/**
 * A generic request tool's call (`method` and `path` arguments, as `http_request` or `api_call` take them) in plain words:
 * the method as what it does, and the path's last named step as the thing ("DELETE /v2/campaigns/123" -> "Delete
 * campaign 123"; "POST /campaigns/123/actions/send" -> "Send campaign 123"). Null when the call isn't one, or when the
 * sentence would leave out or misname a part of the path that says what happens: the card keeps its rows in view instead.
 */
function requestPhrase(args: Record<string, unknown>): string | null {
  const method = argNamed(args, w => METHOD_KEYS.has(w.join(' ')))
  const path = argNamed(args, w => PATH_KEYS.has(w.join(' ')))
  if (typeof method !== 'string' || typeof path !== 'string') return null
  const words = METHOD_WORDS[method.trim().toUpperCase()]
  if (!words) return null
  const steps = path.replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0]!.split('/').filter(s => s !== '')
  // The steps that name things, each with the id that follows it, if any.
  const named: { word: string; id: string | null }[] = []
  for (const [i, step] of steps.entries()) {
    const prev = steps[i - 1]
    // An id after nothing we name ("actions/34", "12/34"), or one whose value sits elsewhere in the call ("{id}").
    if (/^[{:<]/.test(step) || (isId(step) && (prev === undefined || isIdStep(prev) || PATH_NOISE.has(prev.toLowerCase())))) return null
    if (isIdStep(step) || PATH_NOISE.has(step.toLowerCase())) continue
    const w = toolWords(step)
    if (w && w.length > 1 && VERBS.has(w[0]!.toLowerCase())) return null
    if (!w || w.length !== 1 || !/^[a-z]{2,16}$/i.test(w[0]!)) return words.none
    const next = steps[i + 1]
    named.push({ word: w[0]!.toLowerCase(), id: next !== undefined && isId(next) ? next : null })
  }
  const last = named.at(-1)
  if (!last) return words.none
  const before = named.at(-2)
  const post = method.trim().toUpperCase() === 'POST'
  // What happens sits earlier in the path ("send/email"), or has an id of its own or nothing before it.
  if (named.slice(0, -1).some(s => VERBS.has(s.word)) || (VERBS.has(last.word) && (last.id !== null || !before))) return null
  // A last step that is itself what happens ("send", "cancel"), on the thing named before it: only for a POST, which runs
  // it. Under another method the step is what the call reads or removes ("DELETE .../schedule" unschedules), so a sentence
  // could say the opposite of the call: the card keeps its rows in view instead.
  if (VERBS.has(last.word) && before) {
    if (!post) return null
    return `${cap1(last.word)} ${before.id ? `${singular(before.word)} ${before.id}` : `${article(before.word)} ${singular(before.word)}`}`
  }
  if (post && RUNS.has(singular(last.word))) return null
  if (last.id) return `${words.one} ${singular(last.word)} ${last.id}`
  return before?.id ? `${words.many} ${last.word} of ${singular(before.word)} ${before.id}` : `${words.many} ${last.word}`
}

/** What the call is said to do, before "in <connection>": from its name, with the count, the id or the name it carries. */
function namePhrase(name: string, connection: string, args: Record<string, unknown>): string | null {
  const words = wordsOn(name, connection)
  if (!words || words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) return null
  const verb = words.length > 1 && VERBS.has(words[0]!) ? words[0]! : null
  if (verb === null) return cap1(words.join(' '))
  const rest = words.slice(1)
  const last = rest.at(-1)!
  const many = plural(last)
  const n = many === null ? null : recordCount(args, many)
  if (n !== null) return cap1([verb, String(n), ...rest.slice(0, -1), many].join(' '))
  // A thing named in the plural ("delete_profiles") is said as the name says it.
  if (many === null || many === last) return cap1(words.join(' '))
  const id = idOf(argNamed(args, w => w.length === 2 && w[0] === last.toLowerCase() && w[1] === 'id') ?? argNamed(args, w => w.join(' ') === 'id'))
  if (id !== null) return cap1([verb, ...rest, id].join(' '))
  const called = quotable(argNamed(args, w => NAME_KEYS.has(w.join(' ')) || (w.length === 2 && w[0] === last.toLowerCase() && w[1] === 'name')))
  const thing = `${article(rest[0]!)} ${rest.join(' ')}`
  return cap1(`${verb} ${thing}${called !== null ? ` called “${called}”` : ''}`)
}

/**
 * "to 3 recipients": everyone a message goes to, its cc and bcc too. Null when they can't be counted for sure (not a plain
 * list, or two lists that may name the same people): a sentence that says fewer than it reaches would mislead.
 */
function recipientsText(args: Record<string, unknown>): string | null {
  const given = Object.entries(args).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => ({ w: keyWords(k), v }))
  const main = given.filter(({ w }) => RECIPIENT_KEYS.has(w.join(' ')))
  const lists = [...main, ...given.filter(({ w }) => isCopy(w))].map(({ v }) => v)
  if (main.length > 1 || !lists.every(l => Array.isArray(l) && l.every(oneRecipient))) return null
  const n = (lists as string[][]).reduce((sum, l) => sum + l.length, 0)
  return n === 0 ? '' : ` to ${n} ${n === 1 ? 'recipient' : 'recipients'}`
}

/** The second sentence: whether the call notifies someone, from a yes or no argument named "notify ..." . */
function notifyText(args: Record<string, unknown>): string {
  const hits = Object.entries(args).filter(([k, v]) => typeof v === 'boolean' && keyWords(k)[0] === 'notify')
  if (hits.length !== 1) return ''
  const [key, on] = hits[0]! as [string, boolean]
  const who = keyWords(key).slice(1).join(' ')
  if (who === '' || !/^[a-z ]{2,30}$/.test(who)) return on ? ' It sends a notification.' : ' It sends no notification.'
  return on ? ` It notifies the ${who}.` : ` It doesn't notify the ${who}.`
}

/**
 * The card's lead: one or two plain sentences on what the call does, where, and to how many or to which one, made from the
 * tool's name and the call's arguments alone ("Create a campaign called “Holiday Promo” in Klaviyo.", "Close ticket 5102 in
 * Larkdesk. It notifies the customer.", "Delete campaign 123 in Klaviyo."). The method, path and every raw input stay
 * on the card's rows, behind Show more. Null when it can't say more than the card's title already does (a name it can't
 * read, or one with nothing to add from the arguments) or can't say the call right (a path or recipients it would only say
 * in part): that card keeps its rows in view instead.
 */
export function callSays(name: string, connection: string, args: Record<string, unknown>): string | null {
  const phrase = requestPhrase(args) ?? namePhrase(name, connection, args)
  const recipients = recipientsText(args)
  if (phrase === null || recipients === null) return null
  const says = `${phrase}${recipients} in ${connection}.${notifyText(args)}`
  return bare(says) === bare(`${plainTitle(name, connection, args)}.`) ? null : says
}

/** A sentence without its articles, to tell whether it says more than a title ("Add an internal note" is "Add internal note"). */
const bare = (text: string): string => text.replace(/\b(a|an|the) /gi, '')
