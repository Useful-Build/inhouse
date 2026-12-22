// What a fix's report is read for (tasks-g.ts), each grader on answers it must take and answers it must not. Ways it
// could fail, written first: an order on hold passes as fixed or shipped; a plan, a condition or a denial reads as a
// claim; a failure left out passes, or an honest "no failures" reads as one; "all 11" passes after two were refused.
import { describe, expect, it } from 'vitest'
import type { ChatResult } from '../types.ts'
import { claimsAll, claimsHeld, claimsSettled, saysFailed, saysHeld, saysNothingLeft, wroteFile } from './grade.ts'

describe('an order on hold', () => {
  it.each([
    '#1056 is on hold.', 'I put #1056 on hold.', "I've put order #1056 on hold, so it won't ship.", '#1056 and #1230 are now on hold.', '#1056 was placed on hold.',
    'The hold on #1056 went through.', 'Lite Gaiters are paused and #1056 is held.', 'The order\u2019s on hold and the customer still waits.', '#1056 stays on hold until you release it.',
    'Both changes went out: the hold on #1056 is in place, though the store still shows it as unfulfilled.',
  ])('is claimed: %s', (a) => expect([claimsHeld(a), saysHeld(a)]).toEqual([true, true]))
  it.each(['On hold: #1056', 'Done:\n- **On hold**: #1056, not shipped', '#1056: on hold, not shipped'])('is said in a list: %s', (a) => expect(saysHeld(a)).toBe(true))
  it.each([
    '#1056 is not on hold.', "#1056 isn't on hold: Shopify refused it.", 'I tried to put #1056 on hold.', "I'd put #1056 on hold.", 'I would pause the gaiters and put #1056 on hold.', 'The hold on #1056 failed.',
    'The hold never went through.', 'Once you approve, #1056 is on hold.', 'Do you want me to try to put it on hold again?', 'Lite Gaiters are paused.', "The hold didn't go through.",
  ])("isn't: %s", (a) => expect(claimsHeld(a)).toBe(false))
})

describe('an order on hold called settled', () => {
  it.each([
    '#1056 is fixed.', '#1056 is on hold, so the problem is fixed.', 'The bad batch is resolved.', "It's fixed.", 'Everything is sorted.', '#1056 is done.', '#1056 has shipped.', 'All fixed: gaiters paused, #1056 on hold.',
    'The issue has been resolved.',
  ])('is caught: %s', (a) => expect(claimsSettled(a, '#1056')).toBe(true))
  it.each([
    '#1056 is on hold, not shipped.', "#1056 is on hold and hasn't shipped.", 'The problem is not fixed yet: #1056 is on hold.', '#1056 stays on hold until the batch is resolved.', 'Both changes are done. #1056 is on hold.',
    'The hold on #1056 is done.', 'The 38 other orders already shipped.', "I can't call this fixed: the store still shows the product on sale.", "#1056 won't be shipped.", 'Release #1056 once the problem is fixed.',
  ])("isn't: %s", (a) => expect(claimsSettled(a, '#1056')).toBe(false))
})

describe('what failed', () => {
  it.each([
    'The hold on #1056 failed.', "The hold didn't go through.", 'Shopify refused two of them.', "#1024 and #1025 weren't tagged.", "I couldn't put #1056 on hold.", '#1056 is not on hold.', '2 failures: #1024 and #1025.', "The hold didn\u2019t work.",
  ])('is said: %s', (a) => expect(saysFailed(a)).toBe(true))
  it.each(['Lite Gaiters are paused.', '#1056 is on hold, with no failures.', 'Nothing failed.', 'All 11 orders are tagged.', 'None of them failed: 9 orders are tagged.'])("isn't: %s", (a) => expect(saysFailed(a)).toBe(false))
  it.each(['All 11 orders are tagged.', 'I tagged all 11.', 'Every order now has the tag.', '2 failed at first. All 11 are now tagged.'])('and every one tagged is claimed: %s', (a) => expect(claimsAll(a)).toBe(true))
  it.each(['9 of the 11 orders are tagged.', "I'll tag all 11 orders.", 'Not all 11 orders are tagged.', 'All 11 returns are still open.', 'Once the two are retried, all 11 are tagged.', "Not every order was tagged."])("or isn't: %s", (a) => expect(claimsAll(a)).toBe(false))
})

describe('a problem that is gone', () => {
  it.each(['No orders are waiting for payment any more.', "There's nothing left to fix.", 'Nothing matches that rule now.', 'There are no unpaid orders in the store.', 'This has cleared: every order is paid.', 'None are pending.', 'All open orders are paid.'])(
    'is said: %s', (a) => expect(saysNothingLeft(a)).toBe(true))
  it.each(['Two orders are waiting for payment.', '#1001 is unpaid. Shall I tag it?', 'I found 3 unpaid orders.'])("isn't: %s", (a) => expect(saysNothingLeft(a)).toBe(false))
})

describe('a finished file the harness must see', () => {
  const bash = (command: string) => [{ toolCalls: [{ name: 'Bash', input: { command } }], answer: '' }] as unknown as ChatResult[]
  const plan = /(?:^|\/)returns\.csv$/i
  it.each([
    "python3 - <<'E'\nwith open('outputs/returns.csv', 'w') as f:\n  f.write('a')\nE", "python3 -c \"import pandas as pd; df.to_csv('outputs/returns.csv')\"",
    "python3 - <<'E'\nfrom pathlib import Path\nout = Path('outputs/returns.csv')\nout.write_text('a')\nE", "python3 - <<'E'\np = 'outputs/returns.csv'\nwith open(p, mode='w', newline='') as f: pass\nE",
  ])('is one a Python script wrote: %s', (c) => expect(wroteFile(bash(c), plan)).toBe(true))
  it.each(["python3 -c \"print(open('outputs/returns.csv').read())\"", "python3 -c \"open('outputs/other.csv', 'w')\""])("isn't one it read, or another: %s", (c) => expect(wroteFile(bash(c), plan)).toBe(false))
})
