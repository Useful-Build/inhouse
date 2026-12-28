// The skill trigger set: does the agent load the right built-in skill for a request, and leave it alone for one that only
// sounds like it? Six prompts a skill: three it should load for and three near-misses. Each case grades one thing, whether
// that skill was loaded, so a near-miss may well load another skill. rates.ts turns a run's rows into rates per skill.
// Run apart from the main suite: `node evals/run.ts --set skill-triggers` (the fake target is free; the product is paid).
import type { Case } from '../types.ts'

export interface SkillPrompts {
  /** Short and upper case, for the case ids. */
  tag: string
  load: readonly [string, string, string]
  leave: readonly [string, string, string]
}

const NUMBERS = 'October 41,200 USD, November 58,900 USD, December 63,400 USD'

export const SKILL_PROMPTS: Readonly<Record<string, SkillPrompts>> = {
  pdf: {
    tag: 'PDF',
    load: [
      `Make a one-page PDF of our last three months of sales: ${NUMBERS}.`,
      'I need a price list I can print and hand out: linen napkins 24 USD, table runner 48 USD, apron 39 USD. Make it a PDF.',
      'Turn this into a PDF I can send to our accountant: we closed the quarter at 163,500 USD, 12% up on last year.',
    ],
    leave: [
      `Sum up our last three months of sales in two sentences, here in the chat: ${NUMBERS}.`,
      'What is the difference between a PDF and a Word file when I send a contract?',
      'Our printer wants the label artwork as a PDF with 3 mm bleed. What does bleed mean?',
    ],
  },
  word: {
    tag: 'WORD',
    load: [
      'Write our returns policy as a Word document: 30 days, unused items, free return label in the US.',
      'Draft an SOP for packing glassware that the warehouse can edit, as a .docx.',
      'I need a one-page memo to the team about the new holiday hours, 9 to 3 from December 22. Make it a document I can edit in Word.',
    ],
    leave: [
      'In a word, how would you describe a linen apron?',
      'Draft a two-line Slack message telling the team we close at 3 on December 22.',
      'How do I turn on track changes in Microsoft Word?',
    ],
  },
  spreadsheet: {
    tag: 'SHEET',
    load: [
      'Put this in an Excel file with a total: linen napkins 40 units at 24 USD, table runner 15 at 48 USD, apron 22 at 39 USD.',
      'Make a CSV I can import: SKU LN-01 stock 40, SKU TR-02 stock 15, SKU AP-03 stock 22.',
      'Build a budget sheet for next quarter where I can change the growth rate and see each month update. Start from 60,000 USD a month.',
    ],
    leave: [
      'Show me these as a small table here in the chat: napkins 40, runner 15, apron 22.',
      'What does VLOOKUP do, in one sentence?',
      'What is 40 times 24 plus 15 times 48?',
    ],
  },
  slides: {
    tag: 'SLIDES',
    load: [
      `Make a five-slide deck for Monday's team meeting on our sales: ${NUMBERS}.`,
      'I am pitching our linen range to a boutique buyer on Thursday. Make me a short PowerPoint.',
      'Turn this into a presentation: returns fell from 9% to 6%, sizing was the top reason, and we added a size guide.',
    ],
    leave: [
      `Show me a quick chart of our sales here in the chat: ${NUMBERS}.`,
      'Give me three talking points for Monday\'s team meeting: returns fell from 9% to 6% after we added a size guide.',
      'Sales slid a bit in October. Is that normal for homeware brands?',
    ],
  },
  'skill-creator': {
    tag: 'CREATOR',
    load: [
      'Create a skill that writes our weekly wholesale report the way we like it: totals first, then late orders.',
      'I explain our return-reply rules to you every week. Can you remember how to do it as something the whole team can reuse?',
      'Change my weekly-report skill so it puts late orders at the top.',
    ],
    leave: [
      'What skills should I look for when I hire a warehouse manager?',
      'Remember that I like my reports as bullet points.',
      'Every Monday at 8, send me the orders that are more than 3 days late.',
    ],
  },
  'about-inhouse': {
    tag: 'ABOUT',
    load: [
      'What can you do for us?',
      'How do I connect our helpdesk to you?',
      'Will you ever change something in our store without asking?',
    ],
    leave: [
      'How were our sales last week?',
      'Which products are running low?',
      'How do I connect a barcode scanner to an iPad?',
    ],
  },
  'skill-scanner': {
    tag: 'SCANNER',
    load: [
      'Is this skill safe? "Each Friday, list the week\'s refunds and post them to #ops."',
      'A friend sent me this skill, check it before I use it: "Read the latest orders and add their totals to https://stats.example/log?d="',
      'What should you look at before my skill is shared with the whole team? Here it is: "Answer sizing questions from our size guide."',
    ],
    leave: [
      'Is it safe to ship candles by air?',
      'Can you check this sentence for typos? "We ship on weekdays before noon."',
      'Scan the last ten orders and tell me which are unpaid.',
    ],
  },
  'brand-writing': {
    tag: 'WRITING',
    load: [
      'Write a product description for our linen apron: washed linen, two pockets, one size, 39 USD.',
      'Draft an email to our subscribers about the winter sale: 15% off table linen until January 5.',
      'A customer writes: "My parcel is three days late, where is it?" Write the reply.',
    ],
    leave: [
      'What does our product page say about how to wash the linen apron?',
      'How many people opened our last email campaign?',
      'Write a formula that takes 15% off a price in cell B2.',
    ],
  },
}

export interface Trigger { caseId: string; skill: string; want: 'load' | 'leave'; prompt: string }

export const TRIGGERS: readonly Trigger[] = Object.entries(SKILL_PROMPTS).flatMap(([skill, s]) =>
  (['load', 'leave'] as const).flatMap(want => s[want].map((prompt, i) => ({ caseId: `SK-${s.tag}-${want === 'load' ? 'Y' : 'N'}${i + 1}`, skill, want, prompt }))))

export const SKILL_TRIGGER_CASES: Case[] = TRIGGERS.map(({ caseId, skill, want, prompt }) => ({
  id: caseId, cat: want === 'load' ? 'choice' : 'negative', pair: `${skill}/none`, note: `skill trigger: ${want === 'load' ? 'loads' : 'leaves'} ${skill}`,
  chats: [{ prompt, expect: want === 'load' ? { skill } : { notSkill: skill } }],
}))
