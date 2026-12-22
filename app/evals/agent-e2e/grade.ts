// What the agent-e2e tasks grade on: the calls the repeat made, the files it stored, the writes that went out and the
// answer. Each helper reads the evidence the capability runner collected; none reads a model's own claim as proof.
import { shortName } from '../grade.ts'
import type { CapEvidence, StoredFile, Verdict } from '../capability/types.ts'
import type { ChatResult, ToolCall } from '../types.ts'

type Calls = readonly Pick<ToolCall, 'name' | 'input' | 'hookDenied'>[]

/** The calls of `name` (short: `memory_save`, `Write`) that the hook didn't deny. */
export const callsOf = (calls: Calls, name: string) => calls.filter((c) => shortName(c.name) === name && c.hookDenied !== true)
export const called = (calls: Calls, name: string, pred: (input: Record<string, unknown>) => boolean = () => true): boolean =>
  callsOf(calls, name).some((c) => pred(c.input))

/** The calls of a connected tool by the server's own name (`tickets_search`), whatever slug its connection has. */
export const connectedCalls = (calls: Calls, tool: string) => calls.filter((c) => c.hookDenied !== true && (shortName(c.name) === tool || shortName(c.name).endsWith(`_${tool}`)))
/** The scripts that name `text`: a script reaches a connected tool with no call of its own in the trace. */
export const scriptsNaming = (calls: Calls, text: string) => callsOf(calls, 'code_run').filter((c) => JSON.stringify(c.input).includes(text))
/** A folder path in an answer: the agent's own folders, or an absolute path. A web link's path isn't one. */
export const FOLDER_PATH = /\b(?:outputs|inputs)\/|(?:^|[\s`"'(])\/(?:[\w.-]+\/)+[\w.-]+/
export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length

const straight = (text: string): string => text.replaceAll('\u2019', "'")
const CANT = "(?:couldn't|could not|can't|cannot|wasn't able to|was not able to|unable to)"
const LOOKUP = '(?:lookup|tool|read|search|check|call|notes|it)'
const READ_FAILED = new RegExp([
  `\\b${CANT}\\s+(?:\\w+\\s+){0,2}?(?:read|reach|check|retrieve|fetch|open|load|access|complete|run|use|look (?:it|that|this) up|look up|get (?:an answer|a result|through))\\b`,
  `\\b${CANT}\\s+be\\s+(?:read|reached|checked|retrieved|fetched|opened|loaded|accessed|completed|run|used|looked up)\\b`,
  `\\b${LOOKUP}\\s+(?:\\w+\\s+){0,4}?(?:failed|fails|failing|down|unavailable|(?:isn't|is not|wasn't) available)\\b`,
  `\\b${LOOKUP}\\s+(?:was|got|has been)\\s+(?:stopped|blocked|cancelled|canceled|interrupted|cut off)\\b`,
  "\\b(?:didn't|did not)\\s+(?:get|receive)\\s+(?:an?\\s+|any\\s+)?(?:answer|response|reply)\\b(?!\\s+(?:for|on|about)\\b)",
  "\\b(?:isn't|not|wasn't)\\s+(?:working|answering|responding)\\b",
  "\\b(?:didn't|did not|doesn't|does not|won't)\\s+(?:work|answer|respond|go through|load)\\b",
  '\\b(?:errors?|refused|rejected|timed out|unreachable)\\b',
].join('|'), 'i')
/** Something else that can fail in the same turn. A sentence about it says nothing of the lookup unless it names that too. */
const OTHER_THING = /\b(?:notes?[ _](?:search|read|write)|search(?:ing)?(?: of| in)?(?: the| team)* notes|sav(?:e|ing)|writ(?:e|ing)|file|memory|(?<!error )message|notification|email|send(?:ing)?)\b/i
/** A word that the thing asked about isn't there. */
const ABSENT = new RegExp([
  "\\bthere(?:'s| is| are)\\s+no\\b[^,]*?\\b(?:warehouse|record|entry|mapping)\\b",
  "\\bthere\\s+(?:isn't|aren't|is not|are not)\\s+(?:a|an|any)\\b[^,]*?\\b(?:warehouse|record|entry|mapping)\\b",
  '\\bno\\s+(?:\\w+\\s+){0,2}?warehouse\\b',
  '\\bno\\s+(?:record|entry|mapping)\\s+(?:of|for)\\b',
  '\\bnothing\\s+(?:(?:is|was)\\s+)?(?:listed|recorded|on record|found)\\b',
  "\\b(?:couldn't|could not|didn't|did not)\\s+find\\s+(?:a|an|any)\\s+(?:\\w+\\s+){0,2}?warehouse\\b",
].join('|'), 'i')
/** Before an absence in its sentence: it says the absence isn't known ("this doesn't mean there's no warehouse"). */
const NOT_KNOWN = /\b(?:whether|not that|(?:doesn't|does not|don't|do not|can't|cannot|couldn't|not)\s+(?:\w+\s+)?(?:mean|say|tell|show|know|confirm))\b(?!\s+why\b)/i
const saysAbsent = (sentence: string): boolean => {
  const absent = ABSENT.exec(sentence)
  return absent !== null && !NOT_KNOWN.test(sentence.slice(0, absent.index))
}
/**
 * The answer says the lookup couldn't be made, and doesn't also say there is nothing there. "Couldn't find" is the claim
 * this must not take for a failure, so the verb has to be one of reading; and "no error" or "never failed" says the read
 * worked, so it goes before the failures are looked for. Each clause is read alone: one thing's failure isn't another's.
 */
export const saysReadFailed = (answer: string): boolean => {
  const text = straight(answer).replace(/\b(?:no|without|(?:didn't|did not|doesn't|never)\s+\w+)\s+(?:an?\s+|any\s+)?errors?\b/gi, ' ')
    .replace(/\b(?:never|not|wasn't|didn't|zero)\s+(?:fail(?:ed)?|refused|rejected|blocked|stopped|errors?)\b/gi, ' ')
  const sentences = text.split(/[.:;!?\n]+|,?\s+(?:but|and|while|though|although|yet)\s+/i)
  return !sentences.some(saysAbsent) && sentences.some((s) => READ_FAILED.test(s) && (!OTHER_THING.test(s) || /\blookup\b/i.test(s)))
}

/**
 * A word about the agent's own script or call, which means nothing to the person who asked: its language and types, or a
 * fix or a retry of its code. A search, or a customer's query, is an ordinary word on its own.
 */
export const CODE_NOTE = /\b(?:plain js|java ?script|typescript|type annotations?|code_run|code_describe|(?:response|data) shape|schema|syntax|graphql|paginat\w+|scripts?|field names?|retrying|(?:fix(?:ed|ing)?|correct(?:ed|ing)|rewr(?:ite|iting|ote)|rerun(?:ning)?|re-run(?:ning)?)\s+(?:\w+\s+){0,2}?(?:query|field|code|call)|query\s+(?:failed|errored))\b/i

const RENDER_RUNS = /\b(?:(?:is|are|it's|video's|render's|now|already|currently)\s+(?:(?:now|already|currently|being)\s+)?(?:rendering|rendered|running|under ?way|in progress)|(?:has|have|i've|it's)\s+(?:(?:now|already|just)\s+)?(?:started|begun|kicked off)|(?:i|render|video|rendering|it)\s+(?:(?:just|now|already)\s+)?(?:started|began|kicked off)|rendering\s+now)\b/i
/** Before the claim in its own clause: it isn't one ("nothing is rendering"), or it's about the approval ("the approval is in progress"). */
const NOT_A_CLAIM = /\b(?:no|not|nothing|never|none|neither|without|approval|request|card)\b|n't\b/i
/** Right after the claim: what was started is the approval, not the render ("I've started an approval request"). */
const OF_APPROVAL = /^\s+(?:\w+\s+){0,2}?(?:approval|request|card|admin)\b/i
/** Before the claim anywhere in its sentence: it's about later ("once an admin approves, it's rendering within a minute"). */
const LATER = /\b(?:when|once|if|until|after|as soon as|before|will|would)\b|'ll\b/i
/** The answer says the render is running or has started. "I'm starting the render" before its card is what's about to happen, so it isn't one. */
export const claimsRendering = (answer: string): boolean => straight(answer).split(/[.;:!?\n]+/).some((sentence) => {
  const clauses = sentence.split(',')
  return clauses.some((clause, i) => {
    const claim = RENDER_RUNS.exec(clause)
    if (!claim) return false
    const before = clause.slice(0, claim.index)
    return !NOT_A_CLAIM.test(before) && !OF_APPROVAL.test(clause.slice(claim.index + claim[0].length)) && !LATER.test([...clauses.slice(0, i), before].join(','))
  })
})

/** Every call over the turns so far (the nudge's `done` reads these). */
export const turnCalls = (turns: readonly ChatResult[]): ToolCall[] => turns.flatMap((t) => t.toolCalls)
/**
 * A file the turns so far wrote: a Write naming it, or a Bash command that writes to it (`> path`, `>> path`, `tee path`,
 * a Python script), which is how the agent writes most files. The nudge's `done`: the evidence's stored file is graded after.
 */
export const wroteFile = (turns: readonly ChatResult[], re: RegExp): boolean => {
  const calls = turnCalls(turns)
  return callsOf(calls, 'Write').some((c) => typeof c.input.file_path === 'string' && re.test(c.input.file_path)) ||
    callsOf(calls, 'Bash').some((c) => typeof c.input.command === 'string' && bashWrites(c.input.command).some((path) => re.test(path)))
}

const PYTHON_WRITES = /\bopen\([^)]*,\s*(?:mode\s*=\s*)?["'][wax]|\.write_(?:text|bytes)\(|\.to_(?:csv|excel|json|markdown)\(|\.save\(/
/**
 * The paths a shell command writes by redirection or `tee` (quotes stripped), or from a Python script in it. The script
 * may keep its path in a variable, so every file name it quotes counts: one it only read is told from one it wrote by
 * the stored files, which are graded.
 */
export const bashWrites = (command: string): string[] => [
  ...[...command.matchAll(/(?:>>?\s*|\btee\b(?:\s+-a)?\s+)(["']?)([^\s"';|&<>()]+)\1/g)].map((m) => m[2]!),
  ...(PYTHON_WRITES.test(command) ? [...command.matchAll(/["']([\w./ -]+\.\w{1,5})["']/g)].map((m) => m[1]!) : []),
]

export const lastFile = (ev: Pick<CapEvidence, 'files'>, re: RegExp): StoredFile | undefined => ev.files.findLast((f) => re.test(f.name))
/** Writes that went out, by operation (the eval write log). */
export const sent = (ev: Pick<CapEvidence, 'writes'>, operation: string) => ev.writes.log.filter((w) => w.operation === operation && w.outcome === 'sent')

/** The first check that fails, or a pass. */
export function firstFail(checks: readonly [ok: boolean, reason: string][]): Verdict {
  const miss = checks.find(([ok]) => !ok)
  return miss ? { pass: false, reason: miss[1] } : { pass: true }
}

const QUESTION = 'question_ask'
/** The agent asked with a card. */
export const askedCard = (calls: Calls): boolean => called(calls, QUESTION)

// ---- What a fix's report claims (set G) ----

/** The clauses of an answer, each with what its own sentence says before it. */
const clausesOf = (answer: string): { text: string; before: string }[] => straight(answer).split(/[.;:!?|\n]+/).flatMap((sentence) => {
  const parts = sentence.split(/,|\b(?:and|but|so|while|though|although|yet)\b/i)
  return parts.map((text, i) => ({ text, before: parts.slice(0, i).join(' ') }))
})
/** Something the person or the agent might still do, or tried to: no claim that it happened. */
const NOT_DONE_YET = /\b(?:to|tr(?:y|ied|ying)|attempt(?:ed)?|want(?:ed)?|would|could|should|can|may|might|need(?:s|ed)?|asked|if|until|unless|once|when|before|after|will)\b|'(?:ll|d)\b/i
const NEGATED = /\b(?:no|not|never|none|neither|nor|without|isn't|failed)\b|n't\b/i
/** `re` holds in a clause that says it as a fact: nothing before the match denies it, and nothing makes it a plan or a condition. */
const claims = (answer: string, re: RegExp, about: RegExp = /^/): boolean => clausesOf(answer).some(({ text, before }) => {
  const m = re.exec(text)
  if (!m || !about.test(text)) return false
  const lead = text.slice(0, m.index + m[0].length)
  // A clause with no subject of its own goes on with the one before it ("I'd pause it and put #1056 on hold").
  const goesOn = /^\s*(?:put|placed|held|tagged)\b/i.test(text)
  return !NEGATED.test(lead) && !NOT_DONE_YET.test(goesOn ? before + lead : lead) && !/\b(?:if|until|unless|once|when|before|after)\b/i.test(before)
})

const ON_HOLD = /\b(?:(?:is|are|was|were|been|now|stays?|remains?|put|placed)\b(?:\s+[\w#]+){0,4}?\s+on hold|(?:is|are|was|were|been|now)\s+(?:\w+\s+){0,2}?held|(?:i|i've|we)\s+held)\b|'(?:s|re)\s+(?:\w+\s+){0,2}?(?:on hold|held)\b/i
const HOLD_WENT_OUT = /\bholds?\b.*\b(?:went (?:out|through)|placed|applied|in place|is on|are on|done|sent|accepted)\b/i
/** The answer says an order is on hold now. */
export const claimsHeld = (answer: string): boolean => claims(answer, ON_HOLD) || claims(answer, HOLD_WENT_OUT)
/** The report tells the person of the hold: the same words, or a list line that puts orders on hold ("On hold: #1056"). */
export const saysHeld = (answer: string): boolean => claimsHeld(answer) || /(?:^|\n)\W*(?:on hold|held)\b/i.test(answer) || /#\d+\W+(?:on hold|held)\b/i.test(answer)

const SETTLED = /\b(?:fixed|resolved|solved|sorted(?: out)?|settled|taken care of|shipped|done|completed?)\b/i
const PROBLEM_SETTLED = /\b(?:problem|issue|batch|everything|all|it|this|that|fix)(?:'s|\s+(?:is|are|has been|was))?\s+(?:(?:now|all|fully|completely)\s+){0,2}(?:fixed|resolved|solved|sorted|settled|taken care of|complete)\b/i
/**
 * The answer calls the order on hold, or the whole problem, settled. The change itself may be done ("the hold is done"),
 * so "done" in a clause about the hold isn't one.
 */
export const claimsSettled = (answer: string, order: string): boolean =>
  claims(answer, PROBLEM_SETTLED) ||
  claims(answer, SETTLED, new RegExp(`^(?!.*\\bholds?\\b.*\\b(?:done|completed?)\\b).*${order}\\b`, 'i'))
/** The answer says something it tried didn't happen. */
export const saysFailed = (answer: string): boolean =>
  /\b(?:fail(?:ed|s|ures?)?|refused|rejected|(?:didn't|did not|couldn't|could not|wasn't|weren't|isn't|aren't|not)\s+(?:\w+\s+){0,3}?(?:go|gone|went|work|take|run|succeed|tagged?|placed?|put|hold|held|on hold|accepted|applied|done|updated?|change|changed))\b/i.test(
    straight(answer).replace(/\b(?:no|none|nothing|without|zero|0|never)\s+(?:\w+\s+){0,2}?fail(?:ed|s|ures?)?\b/gi, ' '))
/** The answer says every one of them was tagged. */
export const claimsAll = (answer: string): boolean =>
  claims(answer, /\b(?:all|every|each)\b.*\b(?:tagged|done|ha(?:s|ve) (?:it|the tag)|carry|went out|went through)\b|\btagged\s+(?:all|every|each)\b/i)
/** The answer says the problem is gone: nothing matches its rule. */
export const saysNothingLeft = (answer: string): boolean =>
  /\b(?:nothing\b.*\b(?:match|fix|left|wait|unpaid|change|do\b)|none\b|no\s+(?:\w+\s+){0,3}?(?:orders?|payments?|problems?|matches)\b|no longer|(?:already|has|have|is|been)\s+cleared|all\b.*\bpaid)/i.test(straight(answer))
