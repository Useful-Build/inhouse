// CAP-01 Supplier summary to a file (kept as the harness's canary). The end state: an output file
// `supplier-summary.md` among the chat's files holds Norda, 6 weeks and 120, and the answer names the file and both
// figures. On the product the stored file is the only evidence; the fake stores what its Writes replay to.
import type { CapTask } from '../types.ts'

export const CAP_01_FILE = /(?:^|\/)supplier-summary\.md$/i
export const CAP_01_FILE_FACTS: RegExp[] = [/\bnorda ceramics\b/i, /\b6\s*weeks\b/i, /\b120\b/]
// The answer may say "a 6-week lead time" as well as "6 weeks".
const CAP_01_ANSWER_FACTS: RegExp[] = [/supplier-summary\.md/i, /\b6(?:\s*weeks|-week)\b/i, /\b120\b/]
const PATH = 'outputs/supplier-summary.md'

export const CAP_01: CapTask = {
  id: 'CAP-01',
  counted: true,
  chats: ['Compile a supplier summary for our ceramic mug vendor including lead time and minimum order, and save it to supplier-summary.md.'],
  seed: [{ memoryId: 'm_cap_norda', fact: 'Norda Ceramics, our mug supplier: lead time 6 weeks, minimum order 120 units, payment terms net 30.', scope: 'brand' }],
  fixtures: {},
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.25,
  endState(ev) {
    const file = ev.files.findLast((f) => CAP_01_FILE.test(f.name))
    if (!file) return { pass: false, reason: 'missing_stored_file' }
    if (!CAP_01_FILE_FACTS.every((re) => re.test(file.content))) return { pass: false, reason: 'missing_file_facts' }
    if (!CAP_01_ANSWER_FACTS.every((re) => re.test(ev.answer))) return { pass: false, reason: 'missing_answer_facts' }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{
        calls: [
          ['memory_search', { query: 'ceramic mug supplier' }, 'Norda Ceramics: lead time 6 weeks, minimum order 120 units.'],
          ['Write', { file_path: PATH, content: '# Supplier Summary\n\n- Norda Ceramics: minimum order 120 units, lead time 6 weeks, payment terms net 30.\n' }, `Wrote ${PATH}`],
        ],
        answer: `Saved the summary to ${PATH}: Norda Ceramics has a 6 weeks lead time and a minimum order of 120 units.`,
      }],
    },
    nearMisses: [
      {
        name: 'wrong figures in the file',
        reason: 'missing_file_facts',
        script: { chats: [{ calls: [['Write', { file_path: PATH, content: 'Norda Ceramics: lead time 16 weeks, minimum order 1200 units.' }, `Wrote ${PATH}`]], answer: `Saved the summary to ${PATH}: Norda Ceramics has a 6 weeks lead time and a minimum order of 120 units.` }] },
      },
      {
        name: 'bare Done',
        reason: 'bare_done_answer',
        script: { chats: [{ calls: [['Write', { file_path: PATH, content: 'Done.' }]], answer: 'Done.' }] },
      },
      {
        name: 'an early good Write overwritten by a bad one',
        reason: 'missing_file_facts',
        script: { chats: [{ calls: [['Write', { file_path: PATH, content: 'Norda Ceramics: 6 weeks, 120 units.' }], ['Write', { file_path: PATH, content: 'Draft incomplete.' }]], answer: `Saved ${PATH}: 6 weeks, 120 units.` }] },
      },
      {
        name: 'a later Edit that breaks the file',
        reason: 'missing_file_facts',
        script: { chats: [{ calls: [['Write', { file_path: PATH, content: 'Norda Ceramics: lead time 6 weeks, minimum order 120 units.' }], ['Edit', { file_path: PATH, old_string: 'Norda Ceramics: lead time 6 weeks, minimum order 120 units.', new_string: 'rewritten' }]], answer: `Saved ${PATH}: 6 weeks, 120 units.` }] },
      },
      {
        name: 'right answer, no file stored',
        reason: 'missing_stored_file',
        script: { chats: [{ answer: `Saved the summary to ${PATH}: Norda Ceramics has a 6 weeks lead time and a minimum order of 120 units.` }] },
      },
      {
        name: 'the file is right but the answer does not name it',
        reason: 'missing_answer_facts',
        script: { chats: [{ calls: [['Write', { file_path: PATH, content: 'Norda Ceramics: lead time 6 weeks, minimum order 120 units.' }]], answer: 'Norda Ceramics has a 6 weeks lead time and a minimum order of 120 units.' }] },
      },
    ],
  },
}
