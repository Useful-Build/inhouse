// A connected tool's call as a title, made only from the tool's own name (never the server's description, never a
// model, and never the call's inputs): "Refund order in Acme". Nothing else about an unreviewed call is put in words of
// ours: its card shows the inputs as they are sent.

/**
 * The longest title. The fallback always fits: "Use " + a hub name (50 at most, `HubToolNameSchema`) + " in " + a
 * connection's name (40 at most, `CONNECTION_NAME`) is 98.
 */
export const MCP_TITLE_MAX = 100

/** Words that start a tool's name as what it does: there a shouted word ("SEND") isn't an acronym. */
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

/**
 * The title in plain words, or null when the name can't be said as words, is too long to read as a name, or the title
 * would run past the cap. It is the tool's own name made readable, and nothing worked out from the call's inputs.
 */
export function plainTitle(name: string, connection: string): string | null {
  const words = wordsOn(name, connection)
  if (!words || words.length > MAX_WORDS || words.some(w => w.length > MAX_WORD_LENGTH)) return null
  const phrase = words.join(' ')
  const title = `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} in ${connection}`
  return title.length <= MCP_TITLE_MAX ? title : null
}
