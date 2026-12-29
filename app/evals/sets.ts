// The case sets run.ts runs. Every set but `main` is apart from it, so a full run of the main suite costs what it did.
import { HOW_DO_I_CASES } from './about-inhouse/how-do-i.ts'
import { CASES } from './cases.ts'
import { IMAGE_CASES } from './images/cases.ts'
import { MEMORY_CASES } from './memory/cases.ts'
import { SKILL_SCANNER_CASES } from './skill-scanner/cases.ts'
import { SKILL_TRIGGER_CASES } from './skill-triggers/cases.ts'
import type { Case } from './types.ts'

export const SETS: Record<string, Case[] | undefined> = {
  main: CASES, memory: MEMORY_CASES, 'how-do-i': HOW_DO_I_CASES, 'skill-scanner': SKILL_SCANNER_CASES, 'skill-triggers': SKILL_TRIGGER_CASES, images: IMAGE_CASES,
}
export const ALL_CASES: Case[] = [...CASES, ...MEMORY_CASES, ...HOW_DO_I_CASES, ...SKILL_SCANNER_CASES, ...SKILL_TRIGGER_CASES, ...IMAGE_CASES]
