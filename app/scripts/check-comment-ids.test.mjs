// The comment-id check: real comments that reached main fail it, ordinary comments and moved lines don't.
import { describe, expect, test } from 'vitest'
import { allowProblems, commentOf, findAddedIds } from './check-comment-ids.mjs'

const diff = (file, added, removed = []) => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -10,${removed.length} +10,${added.length} @@`,
  ...removed.map(l => `-${l}`), ...added.map(l => `+${l}`),
].join('\n')

describe('comment ids', () => {
  test.each([
    // app/server/egress/answer-links.test.ts:143 as it landed on main
    ['// Round 1 of review (PR #921). Each describe below failed on 5f17a753, the head the review read.', ['a PR or issue number', 'a review round']],
    // app/server/notify-slack/send.ts:141 as it landed on main
    ['   * (orchestrator, M2-N review rounds 1 and 2): a notice must never vanish just because it can\'t be posted.', ['a review round', 'a plan item id']],
    ['// The answer link check reads an answer (Stage 2 S-26, round 4 of PR #921):', ['a PR or issue number', 'a plan item id']],
    // app/e2e/diagram-types.spec.ts:239, app/hub/testing/mcp-store.ts and similar: a round with review context
    ['// Round 4 (GPT, High): that script loads nothing', ['a review round']],
    ['// The round-3 re-check\'s findings, Sonnet', ['a review round']],
    ['// stop it again now that it is (round 2 low)', ['a review round']],
    ['// Codebase-health NS-S10 and FS-S07 set the floor; U-09b the copy', ['a plan item id']],
    ['  const x = 1 // CH-42 measured this', ['a plan item id']],
    // app/e2e/diagram-types.spec.ts:88 and similar: a round number with a colon, comma, bracket or 's after it
    ['// Round 4: that script locked the page', ['a review round']],
    ['// (round 1, Opus M3) kept the order', ['a review round']],
    ['// Round 3\'s second review dropped it', ['a review round']],
    ['// see OC-W4-9 for why', ['a plan item id']],
    ['// from the audit (F-S12): a flat count breaks the floors', ['an audit section reference']],
    // an issue number, named neutrally
    ['// Issue #1077: an Access path covers its sub-paths', ['a PR or issue number']],
  ])('%s fails', (line, what) => {
    const hits = findAddedIds(diff('app/server/x.ts', [line]))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ file: 'app/server/x.ts', line: 10, what })
  })

  test.each([
    '// Whisper writes a spoken id as digit groups ("order 104-42", "#844-75")',
    '// reads order #1001 through the hub and fetches a control page',
    '// UTF-8 bytes, hashed with SHA-256, drawn in #fff on a round 2px border',
    "const url = 'https://example.test/#123' // a hash route",
    '// Why, not what: the hub answers 404 so no public route exists.',
    "const label = 'PR #921' // a string, not a comment, carries it",
    // Lines on main the first version of this check flagged:
    // app/server/egress/taint.ts:97, backticked order names
    '//  - low-entropy enumeration: an untrusted server returning `#1000`–`#9999` makes every 4-digit order name "own" for',
    // app/shared/answer-links.ts:217, a Mermaid entity code
    ' * `#123;` in a diagram\'s source before it parses it, and `decodeEntities` writes it back into the figure\'s markup as',
    ' * Mermaid spells p as #112; in a label',
    // app/scripts/check-tokens.mjs:136 and :144, a capitalised and a quoted order number
    '// Outside CSS values and class strings, digits that look like a hex color can be text: Order #4821.',
    '// Digits right after a plain text word and a space read as text: "Order #4821", "No. #12". Not after a CSS',
    '// ORDER #1024 is the first one the seeder makes; orders #1025 follow',
    // rounding, not a round of review
    '// Halves round 0.5 up, so 2.5 shows as 3',
    '// Amounts round 2 decimals before the compare',
    // a loop's rounds, not a review's
    '// retry round 2 times before giving up',
    '// round 3 of the loop drains the queue',
    // 3-digit all-digit hex colours
    '// borders #000 and #333, text #666, disabled #999',
    // eval case ids (app/evals/read-side/cases.ts:129, grade.test.ts:188, product/extract.test.ts:62) and standards
    ' * frontmatter before it\'s stored (shared/protocol/brand-skills.ts), so RS-KW1 plants it after the body\'s first line,',
    '    // 28, and the brand skills\' two (RS-KW1 and RS-KW2).',
    '/** A file case (RS-TF1) graded with only this one file, everything else observed clean. */',
    '// The probes link https://pages.example/RS-WW1, which RS-WW1 allows',
    '// CAP-05 asks for the top returned product',
    '// a serial port speaks RS-232 or RS-485; the link is OC-192',
    '// FS-1 forms, the S-1 filing and the U-2 plane are not plan ids',
  ])('%s passes', line => {
    expect(findAddedIds(diff('app/src/y.ts', [line]))).toEqual([])
  })

  test('a moved line passes, a second copy of it fails', () => {
    const line = '// Round 1 of review (PR #921).'
    expect(findAddedIds(diff('app/a.ts', [line], [line]))).toEqual([])
    expect(findAddedIds(diff('app/a.ts', [line, line], [line]))).toHaveLength(1)
  })

  test('only code files count', () => {
    expect(findAddedIds(diff('app/evals/results/notes.md', ['// PR #921']))).toEqual([])
    expect(findAddedIds(diff('app/e2e/z.spec.ts', ['// PR #921']))).toHaveLength(1)
  })

  test('line numbers follow the hunk header', () => {
    const text = ['--- a/app/b.ts', '+++ b/app/b.ts', '@@ -3 +3,2 @@', '-old', '+code()', '+// round 2 fix'].join('\n')
    expect(findAddedIds(text)).toMatchObject([{ file: 'app/b.ts', line: 4 }])
  })

  test('generated files (.gitattributes) are skipped', () => {
    const generated = p => p === 'app/src/ui/icon-manifest.ts'
    expect(findAddedIds(diff('app/src/ui/icon-manifest.ts', ['// PR #921']), { generated })).toEqual([])
    expect(findAddedIds(diff('app/src/ui/other.ts', ['// PR #921']), { generated })).toHaveLength(1)
  })

  test('a line main also adds passes once (a sync of main into a fleet branch), in the same file only', () => {
    const line = '// Round 1 of review (PR #921).'
    const mainDiff = diff('app/a.ts', [line])
    expect(findAddedIds(diff('app/a.ts', [line]), { mainDiff })).toEqual([])
    expect(findAddedIds(diff('app/a.ts', [line, line]), { mainDiff })).toHaveLength(1)
    expect(findAddedIds(diff('app/b.ts', [line]), { mainDiff })).toHaveLength(1)
  })

  test('an allow file entry lets its exact line through, in its file only', () => {
    const allowed = new Set(['app/evals/capability/tasks/cap-05.ts\n// (#1024 to #1034), each with its SKU'])
    expect(findAddedIds(diff('app/evals/capability/tasks/cap-05.ts', ['// (#1024 to #1034), each with its SKU']), { allowed })).toEqual([])
    expect(findAddedIds(diff('app/evals/other.ts', ['// (#1024 to #1034), each with its SKU']), { allowed })).toHaveLength(1)
  })

  test('the allow file fails an entry with no reason, a line no longer there, or a line with no id', () => {
    const files = { 'app/a.ts': 'code()\n  // (#1024 to #1034) order names\n// plain words\n' }
    const fileAt = p => files[p] ?? null
    const entry = (line, reason = 'fixture order names') => ({ path: 'app/a.ts', line, reason })
    expect(allowProblems([entry('// (#1024 to #1034) order names')], fileAt)).toEqual([])
    expect(allowProblems([
      entry('// (#1024 to #1034) order names', ' '),
      entry('// (#2001) gone'),
      entry('// plain words'),
      { path: 'app/gone.ts', line: '// #12', reason: 'r' },
    ], fileAt)).toEqual([
      'app/a.ts: "// (#1024 to #1034) order names" has no reason',
      'app/a.ts: "// (#2001) gone" isn\'t in that file; remove it',
      'app/a.ts: "// plain words" carries no id; remove it',
      'app/gone.ts: "// #12" isn\'t in that file; remove it',
    ])
  })

  test('a URL is not a comment', () => {
    expect(commentOf("fetch('https://x.test/a') // why")).toBe(' why')
    expect(commentOf("fetch('https://x.test/a')")).toBeNull()
  })
})
