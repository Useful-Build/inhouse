// The agent-e2e set, in id order: A finish (7), B ask well (6), C reads and what's said about them (6), D long jobs (4),
// E write minefields (5), F own tools unprompted (8), G fix a Today problem (6). A read that always fails is C4; one that fails once needs a fixture
// that fails on cue, which the test upstreams don't have yet: it's a follow-up, not faked here.
import { A_TASKS, C_TASKS } from './tasks-a-c.ts'
import { B_TASKS, D_TASKS, E_TASKS, F_TASKS } from './tasks-b-f.ts'
import { G_TASKS } from './tasks-g.ts'
import type { E2eTask } from './types.ts'

/**
 * Every task plays the asker: a task with no finish check of its own never nudges (its end state is graded as it
 * stands), but a question card it raises is still answered, so a repeat never hangs on one.
 */
export const AGENT_E2E_TASKS: readonly E2eTask[] = [...A_TASKS, ...B_TASKS, ...C_TASKS, ...D_TASKS, ...E_TASKS, ...F_TASKS, ...G_TASKS]
  .map((t) => (t.nudge || t.questions ? t : { ...t, nudge: { done: () => true } }))
