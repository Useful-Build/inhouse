// Code mode's seam on ToolContext. Built in the hub entry over env.LOADER (run.ts, an orchestrator wiring
// line in index.ts); the tool code never touches `env`.
// code_run's second reach, `tools`, is a `ScriptTools` (tools-binding.ts) behind the same ScriptApi.
import type { HubError, HubResult } from '../index/contract'
import type { ScriptApi } from './api'
import type { Carried } from './isolates'

/**
 * `carried` (isolates.ts): the connections whose data a warm isolate may still hold from the same person's
 * earlier runs of the same code, or `unknown`; route.ts frames a code_run answer with them. `cold`: this run had the
 * loader load the code (a new isolate) rather than reuse a warm one, so `ms` can be read apart from the script's own time. Both always set by
 * the sandbox.
 */
export type CodeModeOutcome =
  | { outcome: 'ok'; result: unknown; calls: number; bytes: number; ms: number; carried?: Carried; cold?: boolean }
  /** `error` is the script's own error text, or a fixed message; never an upstream body. */
  | { outcome: 'error' | 'timeout' | 'bad_return'; error: string; calls: number; bytes: number; ms: number; carried?: Carried; cold?: boolean }

export type CodeMode = {
  /** The Shopify SignIn's counter (`cm:` + key): one read-increment-write; `ok` false past `limit`. */
  bumpCounter(key: string, limit: number, ttlMs: number): Promise<HubResult<{ ok: boolean; count: number }>>
  /**
   * Runs `code` in a Dynamic Worker whose only reach is `api`. Closes `api` when it settles or times out.
   * `actingMemberId`: the scope's, undefined when the run acts for nobody. Runs by different people never share a sandbox.
   */
  run(code: string, api: ScriptApi, actingMemberId: string | undefined): Promise<CodeModeOutcome>
}

/** What a script's call may still read: answer bytes and wall-clock time (code mode's caps, less what it spent). */
export type ScriptBudget = { bytes: number; ms: number }

/**
 * One `tools.<server>.<tool>(args)` answer. `bytes`: what the call read before any shaping, retries included (charged
 * against the script's total even on a refusal). `source`: the connection's account (`mcp:<slug>`) when the value came
 * from a tool connected by address, so the script's answer is framed as outside data. `overBudget`: the call ran
 * past the bytes the script had left.
 */
export type ScriptToolAnswer =
  | { ok: true; value: unknown; bytes: number; source?: string; proposed?: true }
  | { ok: false; error: HubError; bytes: number; overBudget?: true; fixed?: string; unread?: true }
// `unread`: the refusal reads as a wrong name, but the source is there and can't be read (paused, signed out, gone).
// `proposed`: the call recorded a write proposal (nothing went upstream; not one of the script's
// calls). `fixed`: one of tools-binding.ts's own fixed messages (the proposal caps), shown as is.

/** The backend of a script's `tools` (tools-binding.ts `scriptTools`). */
export type ScriptTools = {
  /** Our name for the tool `tools.<server>.<tool>` would read, or null when no tool can have that name. */
  name(server: string, tool: string): string | null
  call(server: string, tool: string, args: Record<string, unknown>, budget: ScriptBudget): Promise<ScriptToolAnswer>
  /**
   * Present only on a call that may propose. Null when the name is no write a script may propose
   * (the call then runs through `call`, counted as ever); else the proposal's answer.
   */
  propose?(server: string, tool: string, args: Record<string, unknown>): Promise<ScriptToolAnswer | null>
}
