// The agent-e2e set, in id order: A finish (6), B ask well (6), C independent reads (2), D long jobs (4), E write
// minefields (4), F own tools unprompted (8). The plan's two A tasks on a connection that fails once or always need a
// fixture that fails on cue, which the test upstreams don't have yet: they're a follow-up, not faked here.
import { A_TASKS, C_TASKS } from './tasks-a-c.ts'
import { B_TASKS, D_TASKS, E_TASKS, F_TASKS } from './tasks-b-f.ts'
import type { E2eTask } from './types.ts'

/**
 * Every task plays the asker: a task with no finish check of its own never nudges (its end state is graded as it
 * stands), but a question card it raises is still answered, so a repeat never hangs on one.
 */
export const AGENT_E2E_TASKS: readonly E2eTask[] = [...A_TASKS, ...B_TASKS, ...C_TASKS, ...D_TASKS, ...E_TASKS, ...F_TASKS]
  .map((t) => (t.nudge || t.questions ? t : { ...t, nudge: { done: () => true } }))
