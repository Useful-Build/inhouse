// The Shopify pack's system routine, the store check. Its saved names (the `prompt_ref`
// `morning-check` and the result kind `morning_check`) are as they were. The pack gives its prompt; the result handler
// is core Today code (server/today/check.ts), since the check reads every tool the brand connected, not the store alone.
import type { PackRoutine } from '../../../routines/results.ts'
import { morningCheckHandler } from '../../../today/check.ts'
import { MORNING_CHECK_PROMPT_V10 } from './morning-check.ts'

export const MORNING_CHECK_ROUTINE: PackRoutine = {
  promptRef: 'morning-check',
  kind: 'morning_check',
  prompt: MORNING_CHECK_PROMPT_V10,
  description: 'Checks the store and the other connected tools each morning for what needs a person.',
  handler: morningCheckHandler,
}
