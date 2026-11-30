// Code mode's seam on ToolContext (P5 W2). Built in the hub entry over env.LOADER (run.ts, an orchestrator wiring
// line in index.ts); the tool code never touches `env`.
// Stage 1 M4-K1 (N47): code_run's second reach, `tools`, is a `ScriptTools` (tools-binding.ts) behind the same ScriptApi.
import type { HubError, HubResult } from '../index/contract'
import type { ScriptApi } from './api'
import type { Carried } from './isolates'

/**
 * `carried` (M4-K1, isolates.ts): the connections whose data a warm isolate may still hold from earlier runs of the same
 * code, or `unknown`; route.ts frames a code_run answer with them. Always set by the sandbox.
 */
export type CodeModeOutcome =
  | { outcome: 'ok'; result: unknown; calls: number; bytes: number; ms: number; carried?: Carried }
  /** `error` is the script's own error text, or a fixed message; never an upstream body. */
  | { outcome: 'error' | 'timeout' | 'bad_return'; error: string; calls: number; bytes: number; ms: number; carried?: Carried }

/**
 * Stage 1 M5-P1b (N59): counters bumped together, once per attempt (the SignIn core's `bumpCounters`). `once` marks the
 * attempt; `counters` must all be below their limits, or none is bumped.
 */
export type CounterBump = { once: string; counters: { key: string; limit: number }[]; ttlMs: number }
/** `replay`: `once` was already marked, so nothing was counted again. `full`: the first counter at its limit (nothing written). */
export type CounterBumpAnswer = { ok: true; replay: boolean } | { ok: false; full: string }

export type CodeMode = {
  /** The Shopify SignIn's counter (`cm:` + key): one read-increment-write; `ok` false past `limit`. */
  bumpCounter(key: string, limit: number, ttlMs: number): Promise<HubResult<{ ok: boolean; count: number }>>
  /** Stage 1 M5-P1b: several of the SignIn's counters in one transaction, once per attempt (a poll's day counts). */
  bumpCounters(req: CounterBump): Promise<HubResult<CounterBumpAnswer>>
  /**
   * Runs `code` in a Dynamic Worker whose only reach is `api`. Closes `api` when it settles or times out. `warm` (Stage 1
   * M5-P1b, N60): a poll's check, which keys the isolate apart from every other script's (script.ts `codeScriptId`).
   */
  run(code: string, api: ScriptApi, warm?: { check: string }): Promise<CodeModeOutcome>
}

/** What a script's call may still read: answer bytes and wall-clock time (code mode's caps, less what it spent). */
export type ScriptBudget = { bytes: number; ms: number }

/**
 * One `tools.<server>.<tool>(args)` answer. `bytes`: what the call read before any shaping, retries included (charged
 * against the script's total even on a refusal). `source`: the connection's account (`mcp:<slug>`) when the value came
 * from a tool connected by address, so the script's answer is framed as outside data (N44). `overBudget`: the call ran
 * past the bytes the script had left.
 */
export type ScriptToolAnswer =
  | { ok: true; value: unknown; bytes: number; source?: string; proposed?: true }
  | { ok: false; error: HubError; bytes: number; overBudget?: true; fixed?: string }
// Stage 1 M4-K3 (N48): `proposed`: the call recorded a write proposal (nothing went upstream; not one of the script's
// calls). `fixed`: one of tools-binding.ts's own fixed messages (the proposal caps), shown as is.

/** The backend of a script's `tools` (tools-binding.ts `scriptTools`). */
export type ScriptTools = {
  call(server: string, tool: string, args: Record<string, unknown>, budget: ScriptBudget): Promise<ScriptToolAnswer>
  /**
   * Stage 1 M4-K3 (N48): present only on a call that may propose. Null when the name is no write a script may propose
   * (the call then runs through `call`, counted as ever); else the proposal's answer.
   */
  propose?(server: string, tool: string, args: Record<string, unknown>): Promise<ScriptToolAnswer | null>
}
