// The comment-id check: real comments that reached main fail it, ordinary comments and moved lines don't.
import { describe, expect, test } from 'vitest'
import { commentOf, findAddedIds } from './check-comment-ids.mjs'

const diff = (file, added, removed = []) => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -10,${removed.length} +10,${added.length} @@`,
  ...removed.map(l => `-${l}`), ...added.map(l => `+${l}`),
].join('\n')

describe('comment ids', () => {
  test.each([
    // app/server/egress/answer-links.test.ts:143 as it landed on main
    ['// Round 1 of review (PR #921). Each describe below failed on 5f17a753, the head the review read.', ['a PR number', 'a review round']],
    // app/server/notify-slack/send.ts:141 as it landed on main
    ['   * (orchestrator, M2-N review rounds 1 and 2): a notice must never vanish just because it can\'t be posted.', ['a plan item id']],
    ['// The answer link check reads an answer (Stage 2 S-26, round 4 of PR #921):', ['a PR number', 'a review round', 'a plan item id']],
    ['  const x = 1 // CH-42 measured this', ['a plan item id']],
    ['// from the audit (F-S12): a flat count breaks the floors', ['an audit section reference']],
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

  test('a URL is not a comment', () => {
    expect(commentOf("fetch('https://x.test/a') // why")).toBe(' why')
    expect(commentOf("fetch('https://x.test/a')")).toBeNull()
  })
})
