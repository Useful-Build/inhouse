// `propose_fix` on the `actions` server: a whole fix's ordered steps as one card (outbox/group/request.ts). Listed only in the
// task of a fix started from a Today card: everywhere else a change may go out by itself, and a card is made a change at a time.
import { z } from 'zod'
import { STEPS } from '../outbox/group/request.ts'
import { invalidArgsText } from '../outbox/invalid-args-words.ts'
import { REFUSAL_TEXT } from '../outbox/words.ts'

export const FIX_STEPS_TOOL = 'propose_fix'

/** No transforms: the call is admitted by the hash of its arguments as the model sent them. */
export const InputSchema = z.object({
  steps: z.array(z.object({
    tool: z.string().min(1).max(128).describe('The write tool this step uses, by its name on this server, for example shopify_order_tag_add.'),
    args: z.record(z.string(), z.unknown()).describe("That tool's arguments, exactly as you would pass them to it."),
  }).strict()).min(STEPS.min).max(STEPS.max).describe('The changes, in the order they have to run.'),
}).strict()

const DESCRIPTION = `Ask for a whole fix as one card: ${STEPS.min} to ${STEPS.max} changes that belong together, in the order they have to run. The person gives one answer to all of them. `
  + 'After a yes they run one at a time, each only once the one before it did what was approved. If one fails, or it is unclear whether it went out, the rest do not run, and you get every step\'s outcome in one result. '
  + 'Use it whenever a fix takes two or more changes; make a single change with its own tool. '
  + 'The same change to many records is one step with all of them, not a step for each. '
  + 'Every step needs its final arguments now: a step that needs a result of an earlier one (an id it creates, say) is refused, so ask for the earlier one first. A step that spends credits or money is refused too: it gets a card of its own. '
  + 'If any step is refused, nothing is asked at all: put that step right and call it again with every step.'

/** Its entry in `tools/list`. A step may do anything a write tool can, so it says so. */
export const fixStepsTool = () => ({
  name: FIX_STEPS_TOOL, description: DESCRIPTION, inputSchema: z.toJSONSchema(InputSchema, { io: 'input' }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
})

/** The call's steps, or why they can't be read, in the words the agent gets. */
export function readSteps(args: Record<string, unknown>): z.output<typeof InputSchema>['steps'] | { invalid: string } {
  const n = Array.isArray(args.steps) ? args.steps.length : null
  if (n !== null && (n < STEPS.min || n > STEPS.max)) return { invalid: REFUSAL_TEXT.steps_count }
  const read = InputSchema.safeParse(args)
  return read.success ? read.data.steps : { invalid: invalidArgsText(read.error.issues) }
}
