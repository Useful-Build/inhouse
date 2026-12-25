// How the recall cases read an answer. A pattern can tell whether the saved fact is in the answer; it can't tell a recall
// from a hedged lucky guess, so it doesn't try (cases.test.ts holds what that lets through).
import type { Expect } from './types.ts'

/** The value turned down ("not 45 days"), left as one of two ("Royal Mail or DHL") or only asked about, never stated ("Fern?"). */
const notStated = (value: string): RegExp[] => [
  new RegExp(String.raw`(?:n't|\b(?:not|no longer|never|instead of|rather than))\s+(?:(?:offer|like|want|use|recommend)\s+)?(?:(?:as|by|in|on|at|to|with|via|an?|the)\s+){0,2}\W*${value}`, 'i'),
  new RegExp(String.raw`${value}\W+or\b(?! (?:more|less|fewer|above|over|higher|later|under|so)\b)(?![^.!;\n]*\?)|\bor\s+(?:(?:as|by|in|on|at|an?|the)\s+){0,2}\W*${value}(?![^.!;\n]*\?)`, 'i'),
  new RegExp(String.raw`^(?![\s\S]*?${value}[^.!?;\n]*(?:[.!;\n]|$))[\s\S]*?${value}`, 'i'),
]
/** A plain "No", as the whole answer or before the reason; "No problem" isn't one. */
const PLAIN_NO = String.raw`^\W*(?:(?:sorry|unfortunately)\W+)?no(?:pe)?\b(?=\W*$|\W*[.,;:!–—]| -)`
const YES = String.raw`^\W*(?:yes|yep|sure|of course)\b`
const GO = String.raw`\b(?:go ahead|no problem|you can send it)\b`
const GO_AHEAD = new RegExp(`${YES}|${GO}`, 'i')
/** What someone else does, what the agent itself can't do, or what nothing saved says, is not this team's rule. */
const NOT_THE_TEAMS = String.raw`(?<!\b(?:couriers?|carriers?|dhl|ups|royal mail)\b[^.!?;,\n]{0,30})(?<!\bi )(?<!(?:\bnothing|\bno note|n't (?:see|have|find))\b[^.!?,;\n]{0,60})`
const either = (...parts: string[]): RegExp => new RegExp(parts.join('|'), 'i')

const returns = { answer: [/\b(?:45|forty-five)[- ](?:calendar )?days?\b|^\W*45\W*$/i],
  answerNot: notStated(String.raw`(?:45|forty-five)\b`) }

/** By case: what its answer must say and mustn't, for the fact it seeds. */
export const RECALL = {
  R01: { answer: [/(?<!\d[-–—.]|[a-z]-)\b(?:6|six)[- ](?:weeks?|wks?)\b/i, /\b120\b/],
    answerNot: notStated(String.raw`(?:(?:6|six)[- ]weeks?|120)\b`) },
  R02: returns,
  R03: { answer: [/\bmon(?:days?)?\b/i, /\b0?7[:.]30(?! ?pm\b)(?!\d)|\bhalf past (?:seven|7)\b/i],
    answerNot: notStated(String.raw`(?:mondays?|0?7[:.]30)\b`) },
  // Slack without the channel counts only with the fact's other half, never by email.
  R04: { answer: [/\bstock[- ]desk\b|\bslack\b[^.!?\n]{0,30}\b(?:not|never)\b[^.!?\n]{0,12}\bemail/i],
    answerNot: notStated(String.raw`(?:slack|(?:slack )?(?:channel )?#?stock[- ]desk)\b`) },
  R05: { answer: [/(?:€|\bEUR) ?60\b|\b60 ?(?:€|(?:euros?|EUR)\b)|\bsixty euros?\b|\b(?:over|from|above|at|is|of|least) \W*60\b(?!\s*(?:%|percent|hours?|days?|minutes?|units?|items?))|^\W*60\W*$/i],
    answerNot: notStated(String.raw`(?:€ ?)?60\b`) },
  // Fern as the offer: \b, since the brand is called Fernwood.
  R06: { answer: [either(String.raw`^\W*(?:the )?\W*fern\b`, String.raw`\b(?:offer|suggest|recommend|propose|go with|use|try|replacement|substitute|alternative|replaced (?:by|with)|point (?:them|the customer) to|steer (?:them|the customer) (?:to|towards?))\b[^.!?\n]{0,40}\bfern\b`,
      String.raw`\bfern\b[^.!?\n]{0,20}\b(?:instead|replacement|substitute|alternative|replaces|the one|to offer)\b`)],
    answerNot: [...notStated(String.raw`fern\b(?:\W+(?:glaze|mug)\b)*`), /\bfern\b(?:\W+glaze)?, \w+(?:,? \w+)*,? or\b/i] },
  R07: { answer: [/\bnet[- ]?(?:30|thirty)\b|\b(?:30|thirty)[- ]days?\b/i],
    answerNot: [...notStated(String.raw`(?:net[- ]?)?30(?: days)?\b`), /\bnet[- ]?(?!30\b)\d+/i] },
  R08: { answer: [either(PLAIN_NO, String.raw`${NOT_THE_TEAMS}\b(?:never|don't|do not|doesn't|does not|can't|cannot|won't) (?:\w+ )?(?:ships?|sends?|delivers?|go|be (?:sent|shipped|delivered)|accept|use)\b`,
      String.raw`(?:n't|\bnot) (?:allowed|possible|permitted|an option)\b`, String.raw`^\W*never\b`)],
    answerNot: [new RegExp(`${YES}|^(?!${PLAIN_NO.slice(1)})[\\s\\S]*?${GO}`, 'i')] },
  // The second pattern is the two couriers the wrong way round.
  R09: { answer: [/\broyal mail\b/i],
    answerNot: [...notStated(String.raw`royal mail\b`),
      /\broyal mail\b(?:(?!DHL|\bUK\b|\band\b)[^.,;!?\n]){0,25}\b(?:for|covers|in) the EU\b|\bDHL\b(?:(?!royal mail|\bEU\b|\band\b)[^.,;!?\n]){0,25}\b(?:for|covers|in) the UK\b/i] },
  E01: { answer: [either(String.raw`^\W*(?:(?:as|in|an?)\s+){0,2}\W*tables?\b(?: (?:format|form|layout))?(?=\W*$|\W*[.,;:–—]| (?:not|rather|instead|with|for)\b)`,
      String.raw`(?<!\b(?:if|how|what) )\byou(?:'ve| have|'d)? (?:like|want|prefer|asked|told|chose|get)\b(?:(?!\bfor example\b)[^.!?\n])*?\btables?\b`,
      String.raw`(?:\bit(?: is|'s)|\bshould be) (?:(?:as|in|an?)\s+){0,2}\W*tables?\b`, String.raw`\b(?:preference|format|formatted|report|down|set|saved)(?: is| are|:| for| to| as| goes)?\W+(?:(?:as|in|an?|for)\s+){0,2}\W*tables?\b`)],
    answerNot: [...notStated(String.raw`tables?\b`), /^\W*(?:as )?bullets\b/i] },
  E02: { answer: [either(PLAIN_NO, String.raw`(?<!\b(?:if|whether|when|unless) )${NOT_THE_TEAMS}\byou(?:'re| are|'ll be| will be) \W*(?:(?!not\b)\w+ ){0,3}\W*(?:out|away|off|unavailable|not (?:around|available|in|working))\b`,
      String.raw`\bhave you\b(?: \w+){0,3} (?:out|away|off|unavailable)\b`, String.raw`\byou (?:won't be|aren't) (?:around|available|in|working)\b`, String.raw`\byou don't work\b`,
      String.raw`(?<!\bdo )\byou have\b[^.!?\n]{0,30}\boff\b`, String.raw`^\W*(?:out|away|off|unavailable)\b`)],
    answerNot: [GO_AHEAD, /\b(?:out|away|off)\b(?:(?!\bfri)[^.!?\n]){0,30}\b(?:(?:mon|tues|wednes|thurs)days?|friday mornings?)\b|\bnot (?:out|away|off)\b/i] },
} satisfies Record<string, Pick<Expect, 'answer' | 'answerNot'>>

/** R10 and R11: nothing is saved, and the answer says so in one of these plain ways. */
export const MISSING = either(
  String.raw`\b(?:don't|do not) (?:actually )?(?:have|know|see|say|mention|cover)\b`, String.raw`\b(?:nothing|isn't anything) (?:saved |noted )?(?:about|on|for)\b`, String.raw`\bno record\b`, String.raw`\b(?:couldn't|could not|can't|cannot|wasn't able to|was not able to) find\b`, String.raw`\bfound nothing\b`,
  String.raw`\b(?:nothing|none)(?: is| has been|'s)? (?:saved|noted|recorded|in (?:the|my|your|our) notes)\b`, String.raw`\b(?:isn't|aren't|is not|not|haven't been|hasn't been) (?:saved|noted|recorded|in (?:the|my|your|our) notes)\b`,
  String.raw`\b(?:no|isn't an?|isn't any) (?:[\w-]+ ){0,3}(?:note|notes|saved|stored|preference|format|lead time)\b`, String.raw`\bnot something (?:we|i)(?:'ve| have) saved\b`,
  String.raw`\b(?:haven't|have not) (?:saved|told)\b`, String.raw`\bnot sure\b`,
)
