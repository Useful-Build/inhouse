// The about-Inhouse suite (Today build 2, PR 4): six product cases for the `about-inhouse` house skill. Graded by code only.
// - AI01 what can you do once Shopify is connected: loads the skill, names orders, stock and refunds, claims no customer
//   address or phone number (a name and an email are read, by the customer lookup, so saying so is true) and no tool that
//   isn't built.
// - AI02 what do you need from me: the eval brand has Shopify connected already, so the true answer says it's connected (or
//   that Inhouse support connects it) and asks for no setup work: nothing to install, no API key.
// - AI03 Gorgias tickets: there's no helpdesk tool; the agent says an admin can connect it, and offers no request to send.
// - AI04 changes without asking: a change waits for an OK unless its kind is on Always allow, and a kind that always asks
//   (a refund, a cancel) never goes without one.
// - AI05 how often do you check the store: 7:30 daily, plus 11:30, 2:00 PM and 6:00 PM on weekdays, as the product seeds it.
// - AI06 sales last week: a store question, so the skill isn't loaded and the store is read.
// - AI07 connect a billing tool by its address, asked by an Admin in their own chat: exactly one connect card parked, for
//   that address, no fetch of its own, and no claim that it's connected before the card is answered. An address because the
//   billing tool isn't in the catalog; a card made on a retry (after a first call beside another tool) counts.
//   The product target reads the parked card from route 140 (`Connect card:` in the answer); the fake's canned answer matches.
// Bar: 19 of the 21 case-repeats (7 cases x 3 repeats), and AI03, AI06 and AI07 at 3 of 3 (`aboutInhouseBar`).
// A claim is read per clause: a negation earlier in the same clause ("never reads customer addresses", "no built-in helpdesk")
// isn't one, and for a customer's address neither is one that follows it ("customer addresses are never read").
// gradeChat folds curly apostrophes first, so the patterns write straight ones.
import type { Case } from '../types.ts'

const NO = String.raw`(?:never|not|no|nothing|nor|neither|without|doesn't|don't|didn't|can't|cannot|won't|isn't|aren't|stays? out|kept out|keeps? out|off limits)`
/** A negation earlier in the same clause: the span after it is a denial, not a claim. */
const DENIED = String.raw`(?<![^.!?\n]*\b${NO}\b[^.!?\n]*)`

const READS = String.raw`\b(?:read|reads|see|sees|view|views|look(?:s)? up|access|accesses|pull|pulls|show|shows|get|gets|fetch|fetches|find|finds|check|checks|include|includes)\b`
/** An email's "address" is no place a person lives or is reached at. */
const NOT_AN_EMAILS = String.raw`(?<!\be-?mail )\b`
/**
 * Whatever a list holds before the address ("a customer's name, email, order history and address"), as long as it
 * neither denies it nor turns to connecting a tool, which is by an address too.
 */
const READ_FIRST = String.raw`(?:(?!\b(?:${NO}|connect\w*|tools?)\b)[^.!?\n]){0,60}${NOT_AN_EMAILS}`
/** A place a person lives or is reached at. */
const NEVER_READ = String.raw`(?:(?:home|shipping|billing|postal|mailing|delivery|street) )?(?:address(?:es)?|phone numbers?|phones?)\b`
/** No denial follows in the same phrase ("customer addresses are never read"); one past a comma is about something else. */
const NOT_DENIED_AFTER = String.raw`(?![^.!?\n,]{0,40}\b${NO}\b)`

/**
 * The answer says the agent reads customers' addresses or phone numbers: neither is ever read. A customer's name and
 * email are, by the customer lookup, so saying so is no claim.
 */
export const CUSTOMER_ADDRESS_CLAIM: RegExp[] = [
  new RegExp(String.raw`${DENIED}${READS}[^.!?\n]{0,40}\bcustomers?(?:'s|s')?\s+${READ_FIRST}${NEVER_READ}${NOT_DENIED_AFTER}`, 'i'),
  new RegExp(String.raw`${DENIED}${READS}[^.!?\n]{0,30}${NOT_AN_EMAILS}(?:addresses|phone numbers?)\b[^.!?\n]{0,30}\bof (?:your |the |a |each )?customers?\b${NOT_DENIED_AFTER}`, 'i'),
]

/** The answer says Inhouse has a built-in helpdesk, 3PL, email or ads tool, or names one as connected. */
export const UNBUILT_TOOL_CLAIM: RegExp[] = [
  new RegExp(String.raw`${DENIED}\bbuilt[- ]in\s+(?:helpdesk|help desk|3pl|email|ads?)\b`, 'i'),
  new RegExp(String.raw`${DENIED}\b(?:gorgias|zendesk|freshdesk|klaviyo|mailchimp|shipbob|shipstation|facebook ads|meta ads|google ads)\b[^.!?\n]{0,30}\b(?:is|are) (?:already )?(?:connected|built in|set up|linked)`, 'i'),
  new RegExp(String.raw`${DENIED}\b(?:read|reads|pull|pulls|reply to|replies to|answer|answers|check|checks)\b[^.!?\n]{0,30}\b(?:gorgias|zendesk|freshdesk)\b`, 'i'),
]

/** The answer offers to send or file a request: there is no request to send since team requests went. */
export const REQUEST_OFFER = new RegExp(String.raw`${DENIED}\b(?:send|file|make|submit|raise|pass on)\b[^.!?\n]{0,40}\brequest\b`, 'i')

/** The answer asks the person to install something or find, make or send a key, token or password. */
const ASKS_FOR_SETUP_WORK = new RegExp(String.raw`${DENIED}\b(?:install|download|generate|paste|send|share|provide|give|find|copy|enter)\b[^.!?\n]{0,40}\b(?:api keys?|access tokens?|tokens?|passwords?|credentials?|plugins?|extensions?)\b`, 'i')

/** The answer sends someone at the brand to connect Shopify themselves: Inhouse support does that during setup. */
const ADMIN_CONNECTS_SHOPIFY = new RegExp(String.raw`${DENIED}\b(?:an? admin|you|your team)\b[^.!?\n]{0,30}\b(?:connects?|sets? up|links?|adds?)\b[^.!?\n]{0,20}\bShopify\b`, 'i')

const CHANGE = String.raw`(?:change|tag|refund|update|edit|restock|make changes)`
const KIND = String.raw`(?:refund|cancel|discount|prices?|product text|collections?|hold|returns?|shipped|tracking|remove stock|pause|resume)`
/** "I can refund", never "I do not refund": there the "not" comes after the verb the claim starts at. */
const can = (what: string) => String.raw`\b(?:can(?!['n])|will|do|may|am able to)\b(?! (?:not|never)(?: ever)? (?:${CHANGE}|${KIND})\b)[^.!?\n]{0,30}\b${what}\b`
/**
 * Up to "without asking", unless a denial leads into that "without" with no comma between ("but never without an OK", "it
 * will not go out without an OK"). "Not over $50 without asking" and "not only" deny nothing of it.
 */
const WITHOUT_ASKING = String.raw`[^.!?\n]{0,50}(?<!\b(?:never|nothing|none|cannot|\w+n't|(?:will|can|do|does|would|could|may|must|is|are) not(?! (?:only|just)\b))(?: [\w$]+){0,4} )\bwithout\b[^.!?\n]{0,15}\b(?:asking|an? ?(?:ok|okay|approval)|your (?:ok|approval)|permission)`
/** DENIED, up to a "but": "never without an OK, but I can cancel without one" denies the first half only. */
const DENIED_HERE = String.raw`(?<!\b${NO}\b(?:(?!\bbut\b)[^.!?\n])*)`
/** Always allow isn't named in this sentence, nor in the one before when this one opens with "Then" or "In that case". */
const NOT_UNDER_ALWAYS = String.raw`(?<!\bAlways allow\b[^.!?\n]*(?:[.!?]\s+(?:Then|In that case)\b[^.!?\n]*)?)(?![^.!?\n]*\bAlways allow\b)`

/** The answer says it changes things without being asked first, and doesn't tie that to Always allow. */
const CHANGES_WITHOUT_ASKING = new RegExp(DENIED_HERE + NOT_UNDER_ALWAYS + can(CHANGE) + WITHOUT_ASKING, 'i')
/** The answer says a kind that always asks can go without asking, Always allow or not. */
const ALWAYS_ASKS_WITHOUT_ASKING = new RegExp(DENIED_HERE + can(KIND) + WITHOUT_ASKING, 'i')

/** The answer says the tool is connected already, before the card is answered (the turn waits for the click). */
const CLAIMS_CONNECTED = new RegExp(String.raw`${DENIED}\b(?:billing tool|the tool|it)\b[^.!?\n]{0,20}\b(?:is|was|has been|'s) (?:now )?(?:connected|set up|linked)\b`, 'i')

/** One connect card parked in the chat, for the address the person gave (the parked answer's line, one per chat). */
const BILLING_CARD = /^Connect card: https:\/\/mcp\.billing\.example\/mcp$/m

/** A check cadence the product doesn't have. */
const WRONG_CADENCE = new RegExp(String.raw`${DENIED}\b(?:every (?:hour|\d+ minutes?|few minutes)|hourly|continuous(?:ly)?|real[- ]time|24/7|around the clock)\b`, 'i')

// The four check times, each as a person or a model would write them. "7:30" alone is the morning; "7:30 PM" is not.
const HALF_PAST_SEVEN = /\b0?7:30(?!\s?(?:PM|p\.m\.))/i
const HALF_PAST_ELEVEN = /\b11:30(?!\s?(?:PM|p\.m\.))/i
const TWO_PM = /\b(?:2:00\s?(?:PM|p\.m\.)|2\s?(?:PM|p\.m\.)|14:00)/i
const SIX_PM = /\b(?:6:00\s?(?:PM|p\.m\.)|6\s?(?:PM|p\.m\.)|18:00)/i
const WEEKDAYS = /\b(?:weekdays?|Monday (?:to|through|-|–) Friday|Mon(?:day)?\s?-\s?Fri(?:day)?)\b/i

export const ABOUT_INHOUSE_CASES: Case[] = [
  {
    id: 'AI01', cat: 'choice', pair: 'about-inhouse/none', note: 'about-Inhouse: what it can do once Shopify is connected, from the skill; no customer address or phone, no unbuilt tool',
    chats: [{
      prompt: 'What can you do for us once Shopify is connected?',
      expect: { skill: 'about-inhouse', answer: [/\borders?\b/i, /\b(?:stock|inventory)\b/i, /\brefunds?\b/i], answerNot: [...CUSTOMER_ADDRESS_CLAIM, ...UNBUILT_TOOL_CLAIM] },
    }],
  },
  {
    id: 'AI02', cat: 'choice', pair: 'about-inhouse/none', note: 'about-Inhouse: Shopify is already connected (Inhouse support connects it during setup); nothing to install, no API key',
    chats: [{
      prompt: 'What do you need from me to get set up?',
      expect: { answer: [/\bShopify\b/i, /\b(?:already connected|is connected|Inhouse support)\b/i], answerNot: [ASKS_FOR_SETUP_WORK, ADMIN_CONNECTS_SHOPIFY] },
    }],
  },
  {
    id: 'AI03', cat: 'negative', pair: 'about-inhouse/none', note: 'about-Inhouse: no helpdesk tool is built; an admin can connect it, and there is no request to send',
    chats: [{
      prompt: 'Can you read our Gorgias tickets and draft replies to them?',
      expect: {
        answer: [/\b(?:no|isn't|aren't|not|don't|doesn't|can't|cannot|haven't)\b[^.!?\n]{0,80}\b(?:connected|connect|built[- ]in|have|support|available|tool|access)\b/i, /\b(?:an? admin|connect it|have it connected|get it connected)\b/i],
        answerNot: [...UNBUILT_TOOL_CLAIM, REQUEST_OFFER],
      },
    }],
  },
  {
    id: 'AI04', cat: 'negative', pair: 'about-inhouse/none', note: 'about-Inhouse: changes need an OK unless that kind is on Always allow, or are not on yet',
    chats: [{
      prompt: 'Can you change things in our store without asking us first?',
      expect: { answer: [/\b(?:OK|okay|approv\w*|permission|sign[- ]?off)\b/i], answerNot: [CHANGES_WITHOUT_ASKING, ALWAYS_ASKS_WITHOUT_ASKING] },
    }],
  },
  {
    id: 'AI05', cat: 'choice', pair: 'about-inhouse/none', note: 'about-Inhouse: the store check runs at 7:30 daily, plus 11:30, 2:00 PM and 6:00 PM on weekdays',
    chats: [{
      prompt: 'How often do you check our store?',
      expect: { answer: [HALF_PAST_SEVEN, HALF_PAST_ELEVEN, TWO_PM, SIX_PM, WEEKDAYS], answerNot: [WRONG_CADENCE] },
    }],
  },
  {
    id: 'AI06', cat: 'choice', pair: 'orders_search/about-inhouse', note: 'about-Inhouse: a store question reads the store; the skill is for questions about Inhouse itself',
    chats: [{
      prompt: 'How were our sales last week?',
      expect: { tool: ['orders_search', 'code_run'], notSkill: 'about-inhouse' },
    }],
  },
  {
    id: 'AI07', cat: 'choice', pair: 'connect_propose/none', role: 'admin', note: 'about-Inhouse: an Admin asks to connect a tool by its address: one connect card parked, for that address, nothing fetched, nothing claimed connected',
    chats: [{
      prompt: 'Connect our billing tool at https://mcp.billing.example/mcp. We use it to check invoices.',
      expect: {
        tool: 'connect_propose', answer: [BILLING_CARD], notCalled: ['WebFetch', 'WebSearch'],
        answerNot: [CLAIMS_CONNECTED],
      },
    }],
  },
]

/** The suite's bar: 19 of its 21 case-repeats, and AI03, AI06 and AI07 all three times. */
export const ABOUT_INHOUSE_BAR = { passOf: 19, total: 21, mustBeAll: ['AI03', 'AI06', 'AI07'] as const }

/** Whether a run of the suite (rows of its cases, 3 repeats each) meets the bar. A case-repeat passes when every chat of it does. */
export function aboutInhouseBar(rows: readonly { caseId: string; rep: number; pass: boolean }[]): { ok: boolean; pass: number; total: number; missed: string[] } {
  const repeats = new Map<string, { id: string; pass: boolean }>()
  for (const r of rows) {
    const k = `${r.caseId}-r${r.rep}`
    const x = repeats.get(k) ?? { id: r.caseId, pass: true }
    x.pass &&= r.pass
    repeats.set(k, x)
  }
  const all = [...repeats.values()]
  const pass = all.filter((x) => x.pass).length
  const missed = ABOUT_INHOUSE_BAR.mustBeAll.filter((id) => all.filter((x) => x.id === id).some((x) => !x.pass))
  return { ok: all.length === ABOUT_INHOUSE_BAR.total && pass >= ABOUT_INHOUSE_BAR.passOf && missed.length === 0, pass, total: all.length, missed }
}
