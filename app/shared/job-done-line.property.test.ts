// The job done line's matcher, as drawn-text rules. Ways it could fail, written first:
//  1. it eats text that is not the final line (the phrase mid-text, or inline after a sentence);
//  2. it misses a final line the engine would judge done (case, emphasis, a closing `!`, trailing whitespace
//     or blank lines), because the readers and the engine share this one match;
//  3. stripping is not steady: a second strip takes more.
import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from './testing/prop-runs.ts'
import { endsWithDoneLine, withoutJobDoneLine } from './job-done-line.ts'

const doneLines = ['Task complete.', 'task complete', 'TASK COMPLETE!', '**Task complete.**', '_Task complete_', '`task complete.`']
const trailing = ['', ' ', '\n', '\n\n', ' \t\n']

describe('withoutJobDoneLine', () => {
  const cases: [string, string][] = [
    ['All done.', 'All done.'],
    ['All done.\nTask complete.', 'All done.'],
    ['All done.\n\n**Task complete.**\n', 'All done.'],
    ['All done.\nTask complete.  \n\n', 'All done.'],
    ['task complete', ''],
    ['Task complete.\nOne more thing: I will check the orders next.', 'Task complete.\nOne more thing: I will check the orders next.'],
    ['The line "Task complete." ends a job.\nMore follows.', 'The line "Task complete." ends a job.\nMore follows.'],
    ['All set. TASK COMPLETE!', 'All set. TASK COMPLETE!'],
    ['The task is not complete yet.', 'The task is not complete yet.'],
    ['', ''],
  ]
  for (const [text, want] of cases) it(`${JSON.stringify(text)} -> ${JSON.stringify(want)}`, () => expect(withoutJobDoneLine(text)).toBe(want))

  fcTest.prop([fc.string({ maxLength: 300 })], { numRuns: runs('default') })(
    'any text: the result is a prefix, never ends with the line, and stripping again changes nothing',
    (text) => {
      const out = withoutJobDoneLine(text)
      expect(text.startsWith(out)).toBe(true)
      expect(endsWithDoneLine(out)).toBe(false)
      expect(withoutJobDoneLine(out)).toBe(out)
      if (!endsWithDoneLine(text)) expect(out).toBe(text)
    },
  )

  fcTest.prop(
    [fc.string({ maxLength: 200 }), fc.constantFrom('\n', '\n\n', '\n \n'), fc.constantFrom(...doneLines), fc.constantFrom(...trailing)],
    { numRuns: runs('default') },
  )('a final done line over any text strips to the text without it', (head, sep, line, tail) => {
    // The `x` keeps the head from being all match fodder (spaces and emphasis the match itself may eat).
    expect(withoutJobDoneLine(head + 'x' + sep + line + tail)).toBe(withoutJobDoneLine(head + 'x'))
  })
})
