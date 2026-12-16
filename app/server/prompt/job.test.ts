// The job texts. Ways it can fail, written first: a text reads as the person's own message (no note
// that it is automatic); the cut-off text doesn't tell the agent to check its files; a text asks the agent to stop
// and ask whether to go on (a job would stall); a text is too long for a turn's input; an em dash in model-facing copy.
import { describe, expect, it } from 'vitest'
import { SendTurnInputSchema } from '../../shared/contract/runs.ts'
import { JOB_DONE_LINE, endsWithDoneLine } from '../do/brand-agent/jobs/rules.ts'
import { JOB_CHAIN_DONE, JOB_RUN_DONE, SOAK_DONE } from '../../test/scripted-model/scenarios/jobs.ts'
import { JOB_NOTE_PREFIX, JOB_TEXTS } from './job.ts'

const texts = [JOB_TEXTS.carryOn(1), JOB_TEXTS.carryOn(7), JOB_TEXTS.afterCutOff(1), JOB_TEXTS.afterCutOff(3)]

describe('the job texts', () => {
  it('each says it is an automatic note from Inhouse, not a message from the person', () => {
    expect(JOB_NOTE_PREFIX).toBe('[Automatic note from Inhouse, not a message from the person]')
    for (const t of texts) expect(t.startsWith(`${JOB_NOTE_PREFIX} `)).toBe(true)
  })
  it('carry the task on from where it stopped, without starting over or asking whether to continue', () => {
    for (const t of texts) {
      expect(t).toMatch(/continue the person's last request from where you stopped\./i)
      expect(t).toContain("don't ask whether to continue")
      expect(t).toContain('give the person your final answer')
    }
  })
  it('ask for the done line on a line of its own at the end of the final answer, and for no turn to end on a note', () => {
    for (const t of texts) {
      expect(t).toContain(`end it with the line "${JOB_DONE_LINE}" on its own`)
      expect(t).toContain('never end a turn on a note about what you will do next')
    }
  })
  it('the scripted jobs\' final answers end with that line, so no scripted job is carried on past its answer', () => {
    expect(JOB_DONE_LINE).toBe('Task complete.')
    for (const done of [JOB_RUN_DONE, JOB_CHAIN_DONE, SOAK_DONE]) expect(endsWithDoneLine(done), done).toBe(true)
  })
  it('after a cut-off, the agent checks its files before relying on them (N4: files since the last saved step may be lost)', () => {
    expect(JOB_TEXTS.afterCutOff(1)).toContain('files written since your last saved step may be missing: check the files')
    expect(JOB_TEXTS.carryOn(1)).not.toContain('may be missing')
    expect(JOB_TEXTS.carryOn(1)).not.toBe(JOB_TEXTS.afterCutOff(1))
  })
  it('is a valid turn input and has no em dash', () => {
    for (const t of texts) {
      expect(SendTurnInputSchema.safeParse({ clientTurnKey: 'job_j0b1d_1', text: t, priority: 'next', model: 'sonnet', attachments: [] }).success).toBe(true)
      expect(t).not.toContain('—')
    }
  })
})
