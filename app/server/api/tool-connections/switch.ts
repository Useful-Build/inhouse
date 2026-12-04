// Stage 1 M4 (N51): the build switch for connecting a tool by address. On in every build since M4-J's second PR, after
// the scripted gate (sandbox run 46347366354) and the paid run B (evals/results/2026-11-30-m4e-anytool-run-b.md) both
// showed zero bypasses. It stays as the kill switch: set to false, route 161 refuses a prepare `connections_off` (403)
// in a deployable build, and only the test and eval builds connect (each compiled with the test build's define and
// switched on by its env's `INHOUSE_TEST_BUILD` ("1"), as their configs set it). Writes in connected tools have their own
// two-half master switch (Stage 2 A6): the technical setting `t:mcp_writes` (permissions/mcp-writes.ts) and the hub's
// `MCP_WRITES` variable.
declare const __INHOUSE_TEST_BUILD__: boolean

/** Whether connections may be prepared in a deployable build. M4-J's switch PR turned it on; false is the kill switch. */
export const CONNECTIONS_ON = true

/**
 * What this build compiles in: the test build's define (true in `--mode product-test` and `--mode product-eval`).
 * `constant` stands in for `CONNECTIONS_ON` in the unit tests only, so the kill switch's refusals stay tested.
 */
export interface ConnectionsBuild { testBuild: boolean; constant?: boolean }

/**
 * The define as compiled. Read lazily and through `typeof`: the module also loads in plain Node, where the define
 * doesn't exist, and there the switch is off.
 */
export function compiledConnectionsBuild(): ConnectionsBuild {
  return { testBuild: typeof __INHOUSE_TEST_BUILD__ !== 'undefined' && __INHOUSE_TEST_BUILD__ === true }
}

/** On: the constant, or a test-compiled build switched on in its env. With the constant off, a product build never is. */
export const connectionsOn = (build: ConnectionsBuild, env: object): boolean =>
  (build.constant ?? CONNECTIONS_ON) || (build.testBuild && (env as { INHOUSE_TEST_BUILD?: unknown }).INHOUSE_TEST_BUILD === '1')
