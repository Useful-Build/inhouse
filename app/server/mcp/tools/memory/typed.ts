// Whether the message an admin typed carries a team rule: then the rule is their own words and counts at once
// (store.ts). Measured from the rule's side: every number and every word that means something in it is in the message.
// What else the message says doesn't matter. Only small words and the verbs that join a rule's parts may be the agent's,
// so "UK orders go with DPD" is still theirs as "UK orders ship with DPD". No share of the words would do: a short clause
// added to a long rule is a smaller share than one reworded verb in a short one. Anything unsure is not carried, and waits.
const JOINING_VERBS = new Set('go goes going ship ships shipped shipping send sends sent sending use uses used using'.split(' '))
const SMALL_WORDS = new Set(`a an the and of to in on at by for with as is are am be been being was were do does did done has have had it its this that
  these those there here we us our ours you your yours i me my mine they them their he she his her will would now please`.split(/\s+/))
/** English words that turn a rule around, as they stand once "don't" and the like read "not". None is a word the agent may add or leave out. */
export const NEGATIONS = new Set('not no never without stop stops stopped stopping none nobody nothing neither nor'.split(' '))
/** Two ways to write one word. */
const SAME: Record<string, string> = { '%': 'percent', '€': 'euro', eur: 'euro', $: 'dollar', usd: 'dollar', '£': 'pound', gbp: 'pound', no: 'not', never: 'not' }

/** `1,000`, `1.000` and `1000` alike, and `7,5` as `7.5`: groups of three are thousands, anything else after the last mark is a decimal. */
function numberOf(written: string): string {
  const groups = written.split(/[.,]/)
  const thousands = (g: string[]) => g.length === 1 || (/^[1-9]\d{0,2}$/.test(g[0]) && g.slice(1).every(x => x.length === 3))
  const [whole, decimal] = thousands(groups) ? [groups, ''] : [groups.slice(0, -1), groups[groups.length - 1].replace(/0+$/, '')]
  if (!thousands(whole)) return written
  return `${whole.join('').replace(/^0+(?=\d)/, '')}${decimal === '' ? '' : `.${decimal}`}`
}
/** A word without its plain ending: `returns` and `returned` are `return`, `policies` is `policy`. */
const plain = (word: string) => word.replace(/^(.{2,})ies$/, '$1y').replace(/^(.{3,}?)(?:ing|ed|es|e|s)$/, '$1').replace(/(\p{L})\1$/u, '$1')

/** The numbers, words and signs of `text`, as they are written. */
function wordsOf(text: string): string[] {
  const said = text.normalize('NFKC').toLowerCase().replaceAll('’', "'")
    .replace(/\bcan(?:'?t|not)\b/g, 'can not').replace(/\b(?:do|does|did|wo|is|are|was|were|has|have|had|would)n'?t\b/g, 'not').replace(/n't\b/g, ' not').replace(/'(?:s|re|ve|ll|d|m)\b/g, ' ')
    .replace(/(^|[\s(])[-−–](?=[\d.,€$£])/g, '$1−').replace(/(^|\D)[.,](?=\d)/g, (_, before: string) => `${before}0.`)
  // A digit of another script is a word of its own here: it's the same number only when it's typed the same.
  return said.match(/−?\d+(?:[.,]\d+)*|[\p{L}\p{M}][\p{L}\p{M}\p{N}]*|[\p{N}\p{Sm}\p{Sc}\p{So}%]/gu) ?? []
}
/** Those that mean something, each in one form. */
const meaning = (text: string): string[] =>
  wordsOf(text).filter(t => !SMALL_WORDS.has(t))
    .map(t => (/^−?\d/.test(t) ? t.replace(/\d.*/, numberOf) : JOINING_VERBS.has(t) ? t : plain(SAME[t] ?? t)))

/** Whether the message names every part of the rule: enough to retire it ("we don't use DPD any more"). */
export function carries(message: string, rule: string): boolean {
  const typed = new Set(meaning(message))
  const needed = meaning(rule).filter(t => !JOINING_VERBS.has(t))
  return needed.length > 0 && needed.every(t => typed.has(t))
}

/** Whether a rule saved in these words is the admin's own: the message carries it, and holds no "not" that the rule leaves out. */
export const says = (message: string, rule: string): boolean =>
  carries(message, rule) && (wordsOf(rule).some(t => NEGATIONS.has(t)) || !wordsOf(message).some(t => NEGATIONS.has(t)))
