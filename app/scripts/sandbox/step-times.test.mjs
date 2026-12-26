// step-times.mjs: the run's summary names the five times (image, deploy wait, migrate, warm-up, specs) and every
// step's, and says plainly when one is missing rather than leaving it out.
import { describe, expect, test } from 'vitest'
import { stepTimes } from './step-times.mjs'

const at = s => new Date(Date.UTC(2026, 11, 5, 10, 0, s)).toISOString()
const step = (name, a, b, conclusion = 'success') => ({ name, started_at: at(a), completed_at: at(b), conclusion })
const JOBS = [
  { name: 'check', started_at: at(0), completed_at: at(5), conclusion: 'success', steps: [step('The PR and its head', 0, 5)] },
  {
    name: 'pr-code', started_at: at(5), completed_at: null, status: 'in_progress', steps: [
      step('Build the runner image', 10, 115), step('Wait for the deploy job', 120, 310), step("Warm the runners (release service, the test issuer's key)", 310, 373),
      step('Specs against the deployment', 373, 1573, 'failure'), { name: 'Step times', started_at: at(1574), completed_at: null, conclusion: null, status: 'in_progress' },
    ],
  },
  { name: 'deploy', started_at: at(5), completed_at: at(300), conclusion: 'success', steps: [step('Tear down, create, migrate, seed, deploy', 165, 300)] },
]
const LOG = '2026-12-05T10:02:50.1Z deploy: phase teardown: 20.5 s\n2026-12-05T10:03:10.1Z deploy: phase migrate: 41.0 s\n2026-12-05T10:04:00.1Z deploy: phase worker deploy: 50.2 s\n'

describe('step-times.mjs', () => {
  test('the five key times first, then each job\'s steps and the deploy\'s phases', () => {
    const md = stepTimes(JOBS, LOG)
    expect(md).toContain('| image build | 1 min 45 s |\n| deploy wait | 3 min 10 s |\n| migrate | 41 s |\n| warm-up | 1 min 3 s |\n| specs | 20 min 0 s |')
    expect(md).toContain('| Specs against the deployment | 20 min 0 s | failure |')
    expect(md).toContain('| Step times | not finished | in_progress |')
    expect(md).toContain('| deploy phase: teardown | 21 s | |')
    expect(md).toContain('<summary>deploy: 4 min 55 s (success)</summary>')
  })
  test('a phase is rounded to whole seconds before it is split into minutes', () => {
    const md = stepTimes(JOBS, 'deploy: phase migrate: 119.7 s\ndeploy: phase seed: 59.7 s\n')
    expect(md).toContain('| deploy phase: migrate | 2 min 0 s | |\n| deploy phase: seed | 1 min 0 s | |')
  })
  test('a missing step, a skipped one and a missing deploy log are said, not dropped', () => {
    const jobs = JOBS.map(j => (j.name === 'pr-code' ? { ...j, steps: [{ ...j.steps[0], conclusion: 'skipped' }] } : j))
    const md = stepTimes(jobs, null)
    expect(md).toContain('| image build | skipped |')
    expect(md).toContain('| deploy wait | no such step |')
    expect(md).toContain('| migrate | no deploy log |')
  })
})
