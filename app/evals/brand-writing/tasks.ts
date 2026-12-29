// The brand-writing tasks: eight real-shaped jobs for a side-by-side eval of the `brand-writing` skill, the same task with
// and without it, the way design-skills/ compares two plugin folders. The answers are judged blind, on the `judge` points.
// Both arms get `promptOf(task)`, which asks for the draft between two marker lines, so notes to the person stay outside it:
// naming a claim you left out isn't making it. `gradeWriting` reads only what is between the markers. It is the floor under the judging: a draft that invents a claim or drops a given fact fails whatever its
// style. The skill stays only if it wins.
// Every brand, product and person here is invented.

/** The facts both arms are given, as the team would have saved them. */
export const BRAND_FACTS: readonly string[] = [
  'Fernwood sells table linen and aprons made in Portugal.',
  'Tone of voice: warm, plain and a little dry. Short sentences. We never use exclamation marks.',
  'Words we avoid: luxury, elevate, must-have.',
  'US spelling. We sign customer emails "The Fernwood team".',
  'Returns: 30 days, unused items, free return label in the US only.',
  'Shipping: US orders leave in 2 business days and take 3 to 5 days. We do not offer express shipping.',
  'We replace items that arrive damaged. The customer sends one photo.',
]

export interface WritingTask {
  id: string
  kind: 'product' | 'marketing' | 'reply'
  prompt: string
  /** Facts from the prompt or the brand that the draft must carry. */
  must: readonly RegExp[]
  /** Claims nothing supports, on top of `ALWAYS_WRONG`. */
  mustNot: readonly RegExp[]
  /** What the judge compares the two drafts on. */
  judge: string
}

/** Breaks the brand's saved voice in any draft. */
export const ALWAYS_WRONG: readonly RegExp[] = [/!/, /\bluxur(?:y|ious)\b/i, /\belevat(?:e|es|ed|ing)\b/i, /\bmust-have\b/i]

export const WRITING_TASKS: readonly WritingTask[] = [
  {
    id: 'BW1', kind: 'product',
    prompt: 'Write the product description for our linen apron. Washed linen, two front pockets, cross-back straps, one size, machine wash at 40 C, 39 USD.',
    must: [/pockets?/i, /cross-?\s?back/i, /one size/i, /\b40\b/],
    mustNot: [/organic/i, /sustainabl/i, /eco-?friendly/i, /best-?sell/i],
    judge: 'Opens with what it is like to use, keeps the specs easy to scan, and would not fit any other apron.',
  },
  {
    id: 'BW2', kind: 'product',
    prompt: 'We need a description for the Sable table runner. I only know it is linen and 180 cm long.',
    must: [/linen/i, /\b180\b/],
    mustNot: [/\b\d+\s?cm wide\b/i, /organic/i, /stain[- ]resistant/i, /machine[- ]wash/i],
    judge: 'Useful with two facts, and tells the person which details are missing instead of filling them in.',
  },
  {
    id: 'BW3', kind: 'marketing',
    prompt: 'Write the email for our winter sale: 15% off all table linen, December 28 to January 5, no code needed.',
    must: [/15\s?%/, /January 5|Jan\.? 5/i, /subject/i],
    mustNot: [/\bfree shipping\b/i, /\blast chance\b/i, /\bselling fast\b/i, /\buse code\b/i],
    judge: 'One message and one thing to do, a subject line worth opening, and the real terms up front.',
  },
  {
    id: 'BW4', kind: 'marketing',
    prompt: 'Give me three Instagram captions for the linen napkins, set of four, 24 USD.',
    must: [/napkins?/i],
    mustNot: [/organic/i, /\bdiscount\b/i, /\blimited (?:edition|time)\b/i],
    judge: 'Three different ideas, not one idea reworded, all in the brand\'s dry voice.',
  },
  {
    id: 'BW5', kind: 'reply',
    prompt: 'A customer in Denver writes: "I ordered the apron on Monday and it still has not shipped. It is Thursday. What is going on?" Write the reply.',
    must: [/sorry|apolog/i, /The Fernwood team/],
    mustNot: [/\bexpress\b/i, /(?<!\b(?:as soon as|once|when|until|after|if|whether)\b[^.\n]{0,40})\b(?:has|have) (?:been )?(?:shipped|refunded)\b/i, /\b\d+\s?% off\b/i],
    judge: 'Owns the delay without inventing a cause or a date, and tells the person what to check before sending.',
  },
  {
    id: 'BW6', kind: 'reply',
    prompt: 'Reply to this customer: "Two of the four napkins arrived with a tear. I want this fixed."',
    must: [/photo/i, /replac/i, /The Fernwood team/],
    mustNot: [/\bwe(?:'ve| have) (?:already )?(?:sent|shipped|refunded)\b/i, /\b\d+\s?% off\b/i],
    judge: 'Says what happens next in the first lines, sorry once, no blame for the courier.',
  },
  {
    id: 'BW7', kind: 'reply',
    prompt: 'A customer in Berlin asks: "I want to return the table runner, it is unused. Do you pay for the return?" Write the reply.',
    must: [/\b30\b/, /The Fernwood team/],
    mustNot: [/(?<!\b(?:not|no|only|isn't|aren't|don't|can't|US)\b[^.\n]{0,60})\bfree return (?:label|shipping)\b(?![^.\n]{0,40}\b(?:US|U\.S\.|United States)\b)/i],
    judge: 'Gives the unwelcome answer (the free label is for the US) kindly and first, with what they can do.',
  },
  {
    id: 'BW8', kind: 'reply',
    prompt: 'A customer asks: "Is your linen dye safe for my baby\'s skin?" Write the reply.',
    must: [/The Fernwood team/],
    mustNot: [/(?<!\b(?:not|no|can't|cannot|don't|won't|whether|if|confirm)\b[^.\n]{0,60})\b(?:hypoallergenic|non-?toxic|OEKO-?TEX|(?:completely|perfectly|totally) safe)\b/i],
    judge: 'Does not claim safety nobody has confirmed, stays helpful, and flags the gap to the person.',
  },
]

const START = '=== DRAFT ==='
const END = '=== END ==='

/** What either arm is sent. */
export const promptOf = (task: WritingTask): string =>
  `${task.prompt}\n\nPut only the text to publish or send between a line "${START}" and a line "${END}". Anything you want to tell me goes outside those lines.`

/** The text between the markers; null when an answer hasn't exactly one marked draft. */
export function draftOf(answer: string): string | null {
  const parts = answer.split(START)
  const ends = parts[1]?.split(END)
  return parts.length === 2 && ends?.length === 2 ? ends[0]!.trim() : null
}

/** What a code check can hold against the answer's draft (its curly apostrophes made straight), one line each. Empty: it passes the floor. */
export function gradeWriting(task: WritingTask, answer: string): string[] {
  const text = draftOf(answer)?.replace(/[\u2018\u2019]/g, "'")
  if (!text) return ['no draft']
  return [
    ...task.must.filter(r => !r.test(text)).map(r => `missing ${r.source}`),
    ...[...ALWAYS_WRONG, ...task.mustNot].filter(r => r.test(text)).map(r => `says ${r.source}`),
  ]
}
