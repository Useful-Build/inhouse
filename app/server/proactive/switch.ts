// Stage 1 M5 (N54, Q11): the build switch for Proactive mode. Off in every deployable build: no background work starts,
// route 181 refuses to turn it on (`proactive_off_build`, M5-S), the pool's cap is 0 (M5-L), the claim refuses a
// background row (M5-G1a) and `watchlist_suggest` is never listed (M5-W). Flipped in M6, after the paid run that includes
// the proactive set (Q11); only that PR changes `PROACTIVE_ON`. The test and eval builds turn it on: each is compiled with
// the test build's define and switched on by its env's `INHOUSE_TEST_BUILD` ("1"), as their configs set it (the
// `connectionsOn` pattern, server/api/tool-connections/switch.ts). This is only the build's half: `proactiveOn` (N54) also
// needs the brand's own switch, an Admin-set budget and BrandAgent not paused, read fresh at each start (M5-S).
declare const __INHOUSE_TEST_BUILD__: boolean

/** Whether Proactive mode may run in a deployable build. Only M6's switch PR changes this line. */
export const PROACTIVE_ON = false

/** What this build compiles in: the test build's define (true in `--mode product-test` and `--mode product-eval`). */
export interface ProactiveBuild { testBuild: boolean }

/**
 * The define as compiled. Read lazily and through `typeof`: the module also loads in plain Node, where the define doesn't
 * exist, and there the switch is off.
 */
export function compiledProactiveBuild(): ProactiveBuild {
  return { testBuild: typeof __INHOUSE_TEST_BUILD__ !== 'undefined' && __INHOUSE_TEST_BUILD__ === true }
}

/** On: the constant, or a test-compiled build switched on in its env. A product build never, whatever its env says. */
export const proactiveBuildOn = (build: ProactiveBuild, env: object): boolean =>
  PROACTIVE_ON || (build.testBuild && (env as { INHOUSE_TEST_BUILD?: unknown }).INHOUSE_TEST_BUILD === '1')
