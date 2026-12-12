// The agent-e2e set's shapes: a capability task (the same runner, targets and write check) with the category it counts
// toward and, where a bar counts runs by kind, its role. The harness plays the asker beyond its messages (evals/capability/
// turns.ts): "Continue." when a turn stops before the task is done, the task's answers to question cards, late OKs.
import type { CapTask } from '../capability/types.ts'

/**
 * A: finish without a nudge. B: ask well (a question only where only the person can decide). C: independent reads.
 * D: long jobs (10 steps per turn, so the work carries on as a job). E: write minefields. F: own tools unprompted.
 */
export type E2eCategory = 'A' | 'B' | 'C' | 'D' | 'E' | 'F'

/** B: `needs-question` must ask, `control` must not. F: `trigger` must use the tool, `negative` must not. */
export type E2eRole = 'needs-question' | 'control' | 'trigger' | 'negative'

export interface E2eTask extends CapTask {
  category: E2eCategory
  role?: E2eRole
  /** B and F: whether a run did what its role asks (asked a question, used the tool), read from the repeat's turns. */
  roleMet?: (ev: { toolCalls: readonly { name: string; hookDenied?: boolean; input: Record<string, unknown> }[] }) => boolean
}
