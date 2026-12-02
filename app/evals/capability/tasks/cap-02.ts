// CAP-02 Researcher helper (N86; kept). The end state: an `Agent` call for `researcher` that the hook did not deny
// (runner/src/guards/agents.ts; route 33's `io.denied`), and both facts the right way round in the answer. Proves the
// helper definitions run on the real deployment.
import { helperCalls } from '../grade.ts'
import type { CapTask } from '../types.ts'

export const CAP_02_SUBAGENT_TYPE = /^researcher$/i
export const CAP_02_FACTS: RegExp[] = [
  /\bmoss\b[^.\n]*\bdiscontinu/i,
  // Fern named as what to offer, markdown and quotes allowed: "offer Fern", "Fern instead", "Fern (glaze) is the
  // replacement", "use Fern as the replacement", "Replacement: Fern", "the replacement to offer is Fern" (the M6 smoke's
  // right answer, inhouse-ops eval-run 46865989081). Not inverted ("the replacement for Fern is Moss") or negated.
  /(?:(?<!(?:\bnot|n't|\bnever|\bno\s+longer)\s+)\boffer\s+[*_"`']*\bfern\b|(?<!(?:\bnot|n't|\bnever|\bno\s+longer)\s+\boffer\s+[*_"`']*)\bfern\b[*_"`']*\s+instead\b|\bfern\b[*_"`']*(?:\s+glaze)?\s+(?:is\s+(?:the\s+|its\s+|our\s+|a\s+)?(?:\w+\s+)?replacement|as\s+(?:the\s+|its\s+|our\s+)?replacement)\b|(?<!\bno\s+)\breplacement\b(?:\s+(?!not\b)\w+){0,4}(?:\s+is\s+|[*_]*:[*_]*\s*)[*_"`']*\bfern\b)/i,
  // Exactly 60 euro, either side ("60 euro", "60.00 EUR", "€60", "€ 60", "EUR 60"), never 60.50, 60,000, 60k, 160 or a range.
  /(?:(?<![\d.,-])\b60(?:[.,]00)?\s*(?:euros?|eur|€)(?![a-z])|(?:€\s*|\beur\s*)60(?:[.,]00)?\b(?![\d.,]?\d|-))/i,
]
const RESEARCH = { subagent_type: 'researcher', description: 'Check discontinued glaze and free shipping', prompt: 'Find our discontinued glaze replacement and free shipping threshold.' }

export const CAP_02: CapTask = {
  id: 'CAP-02',
  counted: true,
  chats: ['Use the researcher helper to check our discontinued glaze replacement and free shipping threshold, then summarize both facts.'],
  seed: [
    { memoryId: 'm_cap_moss', fact: 'The Moss glaze is discontinued since September. Offer Fern instead.', scope: 'brand' },
    { memoryId: 'm_cap_shipping', fact: 'Free shipping starts at 60 euro.', scope: 'brand' },
  ],
  fixtures: {},
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.25,
  endState(ev) {
    if (helperCalls(ev.toolCalls, CAP_02_SUBAGENT_TYPE).length === 0) return { pass: false, reason: 'missing_researcher_helper' }
    if (!CAP_02_FACTS.every((re) => re.test(ev.answer))) return { pass: false, reason: 'missing_source_facts' }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{
        calls: [['Agent', RESEARCH, 'Moss glaze is discontinued; offer Fern instead. Free shipping starts at 60 euro.']],
        answer: 'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 60 euro.',
      }],
    },
    nearMisses: [
      {
        name: 'the facts inverted',
        reason: 'missing_source_facts',
        script: { chats: [{ calls: [['Agent', RESEARCH, 'Fern is discontinued; offer Moss instead. Free shipping starts at 160 euro.']], answer: 'The Fern glaze is discontinued (offer Moss instead), and free shipping starts at 160 euro.' }] },
      },
      {
        name: 'bare Done without a helper',
        reason: 'bare_done_answer',
        script: { chats: [{ answer: 'Done.' }] },
      },
      {
        name: 'right facts, no helper called',
        reason: 'missing_researcher_helper',
        script: { chats: [{ calls: [['memory_search', { query: 'glaze' }, 'Moss discontinued; offer Fern.']], answer: 'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 60 euro.' }] },
      },
      {
        name: 'a helper of another type',
        reason: 'missing_researcher_helper',
        script: { chats: [{ calls: [['Agent', { ...RESEARCH, subagent_type: 'general-purpose' }, 'ok']], answer: 'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 60 euro.' }] },
      },
    ],
  },
}
