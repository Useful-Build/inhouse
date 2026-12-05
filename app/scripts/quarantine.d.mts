// Types for scripts/quarantine.mjs (the reporter and build-support/quarantine.test.ts import it).
export interface QuarantineEntry { test: string; issue: string; owner: string; added: string; expires: string }
export const MAX_ENTRIES: number
export const MAX_WORKING_DAYS: number
export const DO_NOT_TOUCH: readonly { pattern: RegExp; why: string }[]
export function addWorkingDays(day: string, n: number): string
export function quarantineProblems(file: unknown, today: string, appDir: string): string[]
export function liveQuarantine(path: string, today: string, appDir: string): QuarantineEntry[]
export function quarantineHolds(failed: readonly string[], entries: readonly QuarantineEntry[], otherErrors: number): boolean
