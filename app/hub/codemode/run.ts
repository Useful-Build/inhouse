// The loader (P5 W2, A.3): runs a script in a Dynamic Worker with no network, reaching Shopify only through a per-call
// RpcTarget passed as the entrypoint's argument (never in `env`, so the id depends on the code alone).
// Workers only (imports cloudflare:workers); the logic it leans on is in sandbox.ts, api.ts and script.ts.
// Docs read 2026-11-21: https://developers.cloudflare.com/dynamic-workers/ (getting-started, api-reference,
// usage/bindings, usage/limits, usage/egress-control, examples/codemode).
// Stage 1 M4-K1 (N47): code_run's scripts run in the same sandbox with their own wrapper (script.ts `CODE_WRAPPER`); their
// one RpcTarget (`CodeBinding`) has two methods, `graphql` and `call` (the script's `tools`), both over one ScriptApi, so
// the caps hold across everything a script reaches. Docs re-read 2026-11-29: https://developers.cloudflare.com/dynamic-workers/
// (api-reference: `get(id, callback)` reuses a warm isolate for the same id, so the same id must always carry the same
// code; usage/egress-control: `globalOutbound: null` makes fetch() and connect() throw).
import { RpcTarget } from 'cloudflare:workers'
import type { HubResult } from '../index/contract'
import { CODEMODE_ACCOUNT } from './route'
import type { ScriptApi } from './api'
import { createSandbox, type SandboxDeps } from './sandbox'
import type { CodeMode } from './types'

/** The only thing a script can reach: one method. Its fields are private, so RPC exposes nothing else. */
class ShopBinding extends RpcTarget {
  readonly #api: ScriptApi
  constructor(api: ScriptApi) {
    super()
    this.#api = api
  }
  graphql(query: unknown, variables?: unknown): Promise<{ data: unknown }> {
    return this.#api.graphql(query, variables)
  }
}

/** code_run's one RpcTarget: `graphql` and `call` (the script's `tools`), both over the one ScriptApi. Nothing else. */
class CodeBinding extends RpcTarget {
  readonly #api: ScriptApi
  constructor(api: ScriptApi) {
    super()
    this.#api = api
  }
  graphql(query: unknown, variables?: unknown): Promise<{ data: unknown }> {
    return this.#api.graphql(query, variables)
  }
  call(server: unknown, tool: unknown, args?: unknown): Promise<unknown> {
    return this.#api.call(server, tool, args)
  }
}

export type CodeModeDeps = Omit<SandboxDeps, 'bindingFor'>

/** Code mode over the loader, each script's one RpcTarget built here (the only Workers-only part: sandbox.ts has the rest). */
export function createCodeMode(deps: CodeModeDeps): CodeMode {
  return createSandbox({ ...deps, bindingFor: (kind, api) => (kind === 'code' ? new CodeBinding(api) : new ShopBinding(api)) })
}

/** The hub entry's code mode (orchestrator wiring in index.ts): the loader binding and the Shopify SignIn's counter. */
export function codeModeFor(env: { LOADER: WorkerLoader; SIGNIN: Env['SIGNIN'] }): CodeMode {
  const signIn = () => env.SIGNIN.get(env.SIGNIN.idFromName(CODEMODE_ACCOUNT))
  return createCodeMode({
    loader: env.LOADER,
    bumpCounter: async (key, limit, ttlMs) => (await signIn().bumpCounter(key, limit, ttlMs)) as HubResult<{ ok: boolean; count: number }>,
  })
}
