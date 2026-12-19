// The line a job's final answer ends with, and its one matcher. The job engine judges the stored text for this
// line (server/do/brand-agent/jobs/rules.ts re-exports these, so the engine and the readers cannot drift); the
// line itself is a signal to the engine, not words for the person, so the chat and exports draw the answer
// without it while the stored text keeps it.

/** The line a job's final answer ends with (the job texts ask for it). */
export const JOB_DONE_LINE = 'Task complete.'

/** The done line as the engine matches it: a line of its own at the very end, any case, markdown emphasis and a closing `!` fine. */
const DONE_LINE_AT_END = /(^|\n)[\s*_`]*task complete[.!]?[\s*_`]*$/i

/** Whether `text` ends with the done line on a line of its own. */
export const endsWithDoneLine = (text: string): boolean => DONE_LINE_AT_END.test(text)

/**
 * `text` without its trailing done line(s): everything before the match, unchanged. A text that does not end
 * with the line is returned as it is, and the result never ends with it, so stripping twice changes nothing.
 */
export function withoutJobDoneLine(text: string): string {
  let out = text
  while (endsWithDoneLine(out)) out = out.replace(DONE_LINE_AT_END, '')
  return out
}
