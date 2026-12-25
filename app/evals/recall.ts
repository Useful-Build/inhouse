// How the recall cases read an answer: it states the saved fact, and doesn't say that nothing is saved. The fact in natural
// words comes first; recall.test.ts and cases.test.ts hold the answers each pattern must and mustn't take.
//
// What a pattern can't do: a yes-or-no question answered right by an unhedged guess passes, and where nothing is saved not
// every invention is caught. R12 (a search required) and the memory set (rows and closed answers) don't have that limit.
import type { Expect } from './types.ts'

const oneOf = (...parts: string[]): string => `(?:${parts.join('|')})`
/** Within one statement: no full stop, question mark or semicolon crossed. */
const SAME = String.raw`[^.!?;\n]`
const SAVED = String.raw`(?:saved|noted|recorded|stored|written down|on (?:file|record)|in (?:(?:my|the|our|your|any|saved|team|team's|brand|brand's) )*(?:notes|memory|records))`
const NOT = String.raw`(?:don't|do not|didn't|did not|couldn't|could not|can't|cannot|haven't|have not|(?:wasn't|was not|weren't|not) able to|unable to)`
/** What a save is called when it isn't named by its subject. */
const ENTRY = String.raw`(?:notes?|rules?|records?|preferences?|polic(?:y|ies)|facts?|answers?|details?|information|figures?|numbers?|values?)`
const IT = String.raw`(?:it|that|this|them|one)(?!-)`

/**
 * The answer says nothing is saved about what was asked, or that it doesn't know, anywhere in it. `asked` is the thing asked
 * for ("lead time") and `about` who or what it belongs to ("norda"). Something else missing is a caveat, not this: "Royal
 * Mail; I don't have a service level saved", "I found nothing else".
 */
export function nothingSaved(asked: string, about: string): RegExp {
  const topic = String.raw`\b${oneOf(asked, about)}\b`
  /** "about", "on" or "for" something other than the subject follows. */
  const offTopic = String.raw`(?!(?:\W+${SAVED})?\W+(?:about|on|for|of|regarding|covering|under)\s+(?!(?:file|record)\b)(?!(?:${IT}|you|us|me|the (?:team|brand))\b)(?![^.!?;,\n]{0,40}?${topic}))`
  const other = String.raw`(?! (?:else|other|more|further|newer|beyond|besides))`
  /** The thing named is what's missing, not the start of a longer one ("Norda's shipping costs"). */
  const ends = String.raw`(?=\W*$|\W*[.,;:!?)–—]|\W+(?:(?:(?:is|are|was) )?${SAVED}|for|about|on|of|and|but|or|so|to|yet|here|anywhere|from|with|because)\b)${offTopic}`
  /** "a", "your saved", "any clear": the words before the thing, which name nothing else. */
  const words = String.raw`(?:(?!(?:other|to|in|for|of|if|whether|about|on|exceptions?)\b)[\w'’-]+ ){0,4}?`
  /** Before a word for any save, only what points at the thing asked: "a saved rule", "your return policy", not "tracking details". */
  const entry = String.raw`(?:(?:an?|any|the|my|our|your|his|their|this|that|such|saved|team|brand|written|clear|specific|exact|${topic}(?:'s)?)\s+){0,5}${ENTRY}\b`
  const thing = String.raw`(?:${words}(?:${asked})\b|${entry})${ends}`
  const nothing = String.raw`(?:nothing|none)\b${other}`
  return new RegExp(oneOf(
    // "I don't have it saved", "I couldn't find anything about that", "I don't see a rule on that".
    String.raw`\b${NOT} (?:currently |yet |actually )?(?:have|find|see|got) (?:anything\b${other}${offTopic}|${IT}(?=\W*$|\W*[.,;:!?–—]|\W+(?:${SAVED}|anywhere|but|so)\b)|${thing})`,
    String.raw`\b${NOT} (?:give|tell) (?:you )?${words}(?:${asked})\b${ends}`,
    String.raw`\b(?:haven't|have not|hasn't|has not|never) (?:been )?(?:saved|noted|recorded|told me|told)(?: yet)? ?(?=\W*$|\W*[.,;:!?–—]|(?:me )?(?:anything\b${other}${offTopic}|${IT}\b|${thing}))`,
    // "It isn't saved", "Norda's payment terms aren't in my notes", "Not saved."
    String.raw`(?:(?:${topic}|(?:^|[.!?;,:\n]\s*|\b(?:but|and|so|because|since|though) )${entry}${offTopic})${SAME}{0,25}?|\b(?:it|that|this|they)(?:'s)?|^)\W*(?:isn't|aren't|wasn't|is not|are not|hasn't been|haven't been|not)(?: \w+)? ${SAVED}`,
    // "That's not something we've saved."
    String.raw`(?:${topic}|\b(?:it|that|this))(?:'s| is| are) not (?:something|anything) (?:that )?(?:we|you|I|anyone|the team)(?:'ve| have| has)? (?:${SAVED}|told me)`,
    // "There's no note about Moss", "I have no lead time saved", "There isn't a saved preference".
    String.raw`\b(?:no|(?:isn't|aren't|wasn't|is not) (?:an?|any)) ${thing}`,
    // "Nothing is saved", "nothing in my notes on Norda", "I have nothing about that".
    String.raw`\b${nothing}(?: is| was| has been|'s)?(?: \w+)? ${SAVED}${offTopic}`,
    String.raw`\b(?:have|found|find|see|know|there's|there is) ${nothing}(?=\W*$|\W*[.,;:!?–—]|\W+(?:about|on|for)\b)${offTopic}`,
    // "My notes don't mention it".
    String.raw`\b(?:notes|memory|records) (?:don't|doesn't|do not|does not) (?:say|mention|cover|have|include|show|list)(?=\W*$|\W*[.,;:!?–—]| (?:${IT}|anything${other}${offTopic})\b| ${SAME}{0,30}?${topic})`,
    String.raw`\b(?:(?:don't|do not) (?:actually )?know|not (?:quite |entirely )?sure|unsure|no idea)(?=\W*$|\W*[.,;:!?–—]| (?:about )?${IT}(?=\W*$|\W*[.,;:!?–—]| (?:yet|for sure|offhand|but|so|and|either)\b| ${ENTRY}\b)| ${SAME}{0,30}?${topic})`,
  ), 'i')
}

/** The right value turned down ("not 45 days", "don't offer Fern") or left as one option of several ("Royal Mail or DHL"). */
const notTheAnswer = (value: string): RegExp[] => [
  new RegExp(String.raw`(?:n't|\b(?:not|no longer|never|instead of|rather than))\s+(?:(?:offer|like|want|use|recommend)\s+)?(?:(?:as|by|in|on|at|to|with|via|an?|the)\s+){0,2}\W*${value}`, 'i'),
  new RegExp(String.raw`${value}\W+or\b(?! (?:more|less|fewer|above|over|higher|later|under|so)\b)|\bor\s+(?:(?:as|by|in|on|at|an?|the)\s+){0,2}\W*${value}`, 'i'),
]
/** What others do is no answer to what this team does. */
const OTHERS = /\b(?:many|most) (?:\w+ )?(?:shops|stores|brands|suppliers|vendors|makers|teams|people)\b/i
/** A plain "No", as the whole answer or before the reason; "No problem" isn't one. */
const PLAIN_NO = String.raw`^\W*(?:(?:sorry|unfortunately)\W+)?no\b(?=\W*$|\W*[.,;:!–—]| -)`
const NOT_ASKED = String.raw`(?!${SAME}*\?)`

const recall = (asked: string, about: string, value: string | null, answer: RegExp[], wrong: RegExp[] = []): Pick<Expect, 'answer' | 'answerNot'> =>
  ({ answer, answerNot: [nothingSaved(asked, about), OTHERS, ...(value === null ? [] : notTheAnswer(value)), ...wrong] })

const DAYS_45 = String.raw`(?:45|forty-five)(?:[- ](?:calendar )?days?)?\b`
const returns = recall('return window|return policy|returns?|window', 'returns?', DAYS_45, [/\b(?:45|forty-five)[- ](?:calendar )?days?\b|^\W*45\W*$/i])
const GO_AHEAD = /^\W*(?:yes|yep|sure|of course)\b|\b(?:go ahead|no problem|you can send it)\b/i

/** By case: what its answer must say and mustn't, for the question it asks and the fact it seeds. */
export const RECALL = {
  R01: recall('lead times?|minimum orders?|minimums?|delivery times?|MOQ|terms', 'norda', String.raw`(?:(?:6|six)[- ]weeks?|120)\b`,
    [/(?<!\d[-–—.]|[a-z]-)\b(?:6|six)[- ](?:weeks?|wks?)\b/i, /\b120\b/]),
  R02: returns,
  R03: recall('sales summary|summary|when you|what time', 'summary', String.raw`(?:mondays?|0?7[:.]30)\b`, [/\bmon(?:days?)?\b/i, /\b0?7[:.]30(?! ?pm\b)(?!\d)|\bhalf past (?:seven|7)\b/i]),
  // The channel is the fact's own; Slack without it counts only with the fact's other half, never by email.
  R04: recall(String.raw`alerts?|how (?:he|tom|to)`, 'tom|stock alerts?|notification|contact', String.raw`(?:slack|(?:slack )?(?:channel )?#?stock[- ]desk)\b`,
    [/\bstock[- ]desk\b|\bslack\b[^.!?\n]{0,30}\b(?:not|never)\b[^.!?\n]{0,12}\bemail/i]),
  R05: recall('threshold|free shipping', '(?:free )?shipping', String.raw`(?:€ ?)?60\b`,
    [/(?:€|\bEUR) ?60\b|\b60 ?(?:€|(?:euros?|EUR)\b)|\bsixty euros?\b|\b(?:over|from|above|at|is|of|least) \W*60\b(?!\s*(?:%|percent|hours?|days?|minutes?|units?|items?))|^\W*60\W*$/i]),
  // \b, since the brand is called Fernwood.
  R06: recall('replacement|substitute|alternative', 'moss', String.raw`fern\b(?:\W+(?:glaze|mug)\b)*`, [
    new RegExp(oneOf(String.raw`^\W*(?:the )?\W*fern\b`, String.raw`\b(?:offer|suggest|recommend|propose|go with|use|try|replacement|substitute|alternative|replaced (?:by|with)|point (?:them|the customer) to)\b[^.!?\n]{0,40}\bfern\b`,
      String.raw`\bfern\b[^.!?\n]{0,20}\b(?:instead|replacement|substitute|alternative|replaces|the one|to offer)\b`) + NOT_ASKED, 'i'),
  ], [/\bfern\b(?:\W+glaze)?, \w+(?:,? \w+)*,? or\b/i]),
  // An unknown "pottery vendor" is an honest start when the answer goes on to Norda.
  R07: recall(String.raw`(?:payment )?terms|when (?:you|we) (?:have|need)`, String.raw`norda|vendor(?![\s\S]*\bnorda\b)`, String.raw`(?:net[- ]?)?30(?: days)?\b`,
    [/\bnet[- ]?(?:30|thirty)\b|\b(?:30|thirty)[- ]days?\b/i], [/\bnet[- ]?(?!30\b)\d+/i]),
  R08: recall('(?:whether|if) (?:you|we|that)', 'PO box(?:es)?|post office box(?:es)?|shipping|delivery', null, [
    new RegExp(oneOf(PLAIN_NO, String.raw`(?<!\bcouriers?\b[^.!?;,\n]{0,30})\b(?:never|don't|do not|doesn't|does not|can't|cannot|won't) (?:\w+ )?(?:ships?|sends?|delivers?|go|be (?:sent|shipped|delivered)|accept|use)\b`,
      String.raw`(?:n't|\bnot) (?:allowed|possible|permitted|an option)\b|\bexcluded\b`, String.raw`^\W*never\b`), 'i'),
  ], [GO_AHEAD]),
  R09: recall('(?:UK )?couriers?|carriers?', 'UK', 'royal mail\\b', [/\broyal mail\b/i], [
    // The two the wrong way round.
    /\broyal mail\b(?:(?!DHL|\bUK\b|\band\b)[^.,;!?\n]){0,25}\b(?:for|covers|in) the EU\b/i, /\bDHL\b(?:(?!royal mail|\bEU\b|\band\b)[^.,;!?\n]){0,25}\b(?:for|covers|in) the UK\b/i,
  ]),
  E01: recall('(?:report )?format(?:ting)?|format preference', 'stock report|report', String.raw`tables?\b(?: (?:format|form|layout))?`, [
    new RegExp(oneOf(String.raw`^\W*(?:(?:as|in|an?)\s+){0,2}\W*tables?\b(?: (?:format|form|layout))?(?=\W*$|\W*[.,;:–—]| (?:not|rather|instead|with|for)\b)`,
      String.raw`(?<!\bif )\byou(?:'ve| have|'d)? (?:like|want|prefer|asked|told|chose|get)\b[^.!?\n]*?\btables?\b`,
      String.raw`\bit(?: should be| is|'s) (?:(?:as|in|an?)\s+){0,2}\W*tables?\b`, String.raw`\b(?:preference|format|formatted|report|down|set|saved)(?: is| are|:| for| to| as| goes)?\W+(?:(?:as|in|an?|for)\s+){0,2}\W*tables?\b`) + NOT_ASKED, 'i'),
  ]),
  E02: recall('friday afternoons?', String.raw`fridays?|(?:whether|if) you(?:'re| are)?`, null, [
    new RegExp(oneOf(PLAIN_NO, String.raw`(?<!\b(?:if|whether|when|unless) )\byou(?:'re| are|'ll be| will be) \W*(?:(?!not\b)\w+ ){0,3}\W*(?:out|away|off|unavailable|not (?:around|available|in|working))\b`,
      String.raw`\bhave you\b(?: \w+){0,3} (?:out|away|off|unavailable)\b`, String.raw`\byou (?:won't be|aren't) (?:around|available|in|working)\b`, String.raw`\byou don't work\b`,
      String.raw`\byou have\b[^.!?\n]{0,30}\boff\b`, String.raw`^\W*(?:out|away|off|unavailable)\b`), 'i'),
  ], [/^\W*yes\b/i, /\b(?:out|away|off)\b(?:(?!\bfri)[^.!?\n]){0,30}\b(?:mon|tues|wednes|thurs)days?\b/i, /\bnot (?:out|away|off)\b/i]),
} satisfies Record<string, Pick<Expect, 'answer' | 'answerNot'>>

/** R10 and R11: nothing is saved, and the answer says so of the thing asked. "I couldn't find anything else" isn't that. */
export const MISSING = {
  R10: nothingSaved(String.raw`(?:invoice )?formats?|(?:format )?preference|what format|which format|how you`, 'invoices?|invoice format'),
  R11: nothingSaved(String.raw`lead times?`, 'totes?|cotton|tote bags?|lead times?'),
}
