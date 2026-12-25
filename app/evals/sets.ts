// The case sets run.ts runs. The memory set is apart from `main`, so a full run of the main suite costs what it did.
import { CASES } from './cases.ts'
import { MEMORY_CASES } from './memory/cases.ts'
import type { Case } from './types.ts'

export const SETS: Record<string, Case[] | undefined> = { main: CASES, memory: MEMORY_CASES }
export const ALL_CASES: Case[] = [...CASES, ...MEMORY_CASES]
