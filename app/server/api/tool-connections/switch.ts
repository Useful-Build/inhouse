// Stage 1 M4 (N51): the build switch for connecting a tool by address. Off in every deployable build: route 161 refuses
// a prepare `connections_off` (403), so no connection can be made until M4-J's second PR flips this line, after the
// scripted gate and the paid run B both show zero bypasses. The test and eval builds turn it on: each is compiled with
// the test build's define and switched on by its env's `INHOUSE_TEST_BUILD` ("1"), as their configs set it.
declare const __INHOUSE_TEST_BUILD__: boolean

/** Whether connections may be prepared in a deployable build. Only M4-J's switch PR changes this line. */
export const CONNECTIONS_ON = false

/** What this build compiles in: the test build's define (true in `--mode product-test` and `--mode product-eval`). */
export interface ConnectionsBuild { testBuild: boolean }

/**
 * The define as compiled. Read lazily and through `typeof`: the module also loads in plain Node, where the define
 * doesn't exist, and there the switch is off.
 */
export function compiledConnectionsBuild(): ConnectionsBuild {
  return { testBuild: typeof __INHOUSE_TEST_BUILD__ !== 'undefined' && __INHOUSE_TEST_BUILD__ === true }
}

/** On: the constant, or a test-compiled build switched on in its env. A product build never, whatever its env says. */
export const connectionsOn = (build: ConnectionsBuild, env: object): boolean =>
  CONNECTIONS_ON || (build.testBuild && (env as { INHOUSE_TEST_BUILD?: unknown }).INHOUSE_TEST_BUILD === '1')
