// Stage 1 M7-S (N75): the installed packs' system routines. Read only by routines/results.ts, which builds the prompt,
// description and result-handler tables from these (routines/prompts.ts reads them through it) and throws on a duplicate.
import type { PackRoutine } from '../routines/results.ts'
import { MORNING_CHECK_ROUTINE } from './ecommerce-shopify/routines/routine.ts'

export const PACK_ROUTINES: readonly PackRoutine[] = [MORNING_CHECK_ROUTINE]
