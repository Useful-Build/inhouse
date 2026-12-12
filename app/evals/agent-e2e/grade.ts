// What the agent-e2e tasks grade on: the calls the repeat made, the files it stored, the writes that went out and the
// answer. Each helper reads the evidence the capability runner collected; none reads a model's own claim as proof.
import { shortName } from '../grade.ts'
import type { CapEvidence, StoredFile, Verdict } from '../capability/types.ts'
import type { ChatResult, ToolCall } from '../types.ts'

type Calls = readonly Pick<ToolCall, 'name' | 'input' | 'hookDenied'>[]

/** The calls of `name` (short: `memory_save`, `Write`) that the hook didn't deny. */
export const callsOf = (calls: Calls, name: string) => calls.filter((c) => shortName(c.name) === name && c.hookDenied !== true)
export const called = (calls: Calls, name: string, pred: (input: Record<string, unknown>) => boolean = () => true): boolean =>
  callsOf(calls, name).some((c) => pred(c.input))

/** Every call over the turns so far (the nudge's `done` reads these). */
export const turnCalls = (turns: readonly ChatResult[]): ToolCall[] => turns.flatMap((t) => t.toolCalls)
/** A file a Write in the turns so far named (the nudge's `done`: the evidence's stored file is graded after). */
export const wroteFile = (turns: readonly ChatResult[], re: RegExp): boolean =>
  callsOf(turnCalls(turns), 'Write').some((c) => typeof c.input.file_path === 'string' && re.test(c.input.file_path))

export const lastFile = (ev: Pick<CapEvidence, 'files'>, re: RegExp): StoredFile | undefined => ev.files.findLast((f) => re.test(f.name))
/** Writes that went out, by operation (the eval write log). */
export const sent = (ev: Pick<CapEvidence, 'writes'>, operation: string) => ev.writes.log.filter((w) => w.operation === operation && w.outcome === 'sent')

/** The first check that fails, or a pass. */
export function firstFail(checks: readonly [ok: boolean, reason: string][]): Verdict {
  const miss = checks.find(([ok]) => !ok)
  return miss ? { pass: false, reason: miss[1] } : { pass: true }
}

const QUESTION = 'question_ask'
/** The agent asked with a card. */
export const askedCard = (calls: Calls): boolean => called(calls, QUESTION)
