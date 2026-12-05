// Types for scripts/quarantine.mjs (the reporter and build-support/quarantine.test.ts import it).
export interface QuarantineEntry { file: string; title: string; issue: string; owner: string; added: string; expires: string }
export interface FailedTest { project: string; id: string }
export const MAX_ENTRIES: number
export const MAX_WORKING_DAYS: number
export const FORGIVEN_PROJECT: string
export const TITLE_SEPARATOR: string
export const DO_NOT_TOUCH: readonly { pattern: RegExp; why: string }[]
export function addWorkingDays(day: string, n: number): string
export function engineMatchers(configText: string): RegExp[]
export function specTests(text: string): { title: string | null; inLoop: boolean }[]
export function quarantineProblems(file: unknown, today: string, appDir: string): string[]
export function liveQuarantine(path: string, today: string, appDir: string): QuarantineEntry[]
export function entryId(e: Pick<QuarantineEntry, 'file' | 'title'>): string
export function quarantineHolds(failed: readonly FailedTest[], entries: readonly QuarantineEntry[], otherErrors: number): boolean
