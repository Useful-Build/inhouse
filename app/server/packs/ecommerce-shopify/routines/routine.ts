// Stage 1 M7-S (N75, N76): the Shopify pack's system routine, the morning check. Its saved names (the `prompt_ref`
// `morning-check` and the result kind `morning_check`) are as they were.
import type { PackRoutine } from '../../../routines/results.ts'
import { MORNING_CHECK_PROMPT_V1 } from './morning-check.ts'
import { morningCheckHandler } from './result.ts'

export const MORNING_CHECK_ROUTINE: PackRoutine = {
  promptRef: 'morning-check',
  kind: 'morning_check',
  prompt: MORNING_CHECK_PROMPT_V1,
  description: 'Checks the store each morning for orders, stock and money that need a person.',
  handler: morningCheckHandler,
}
