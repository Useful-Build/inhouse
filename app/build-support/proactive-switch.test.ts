// Stage 1 M5-R (N54, Q11): Proactive mode's build switch per build, from the real build inputs. Ways it can fail:
//  1. the product build compiles the test define in, or its config sets `INHOUSE_TEST_BUILD`, so it reads on;
//  2. the test or eval build drops the define or its config's `INHOUSE_TEST_BUILD`, so the specs and evals that need
//     Proactive mode on (M5-X, M5-J) would run with it off.
// The define per mode is vite.config.ts's own; the env is each build's wrangler config's `vars`.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { UserConfig } from 'vite'
import viteConfig from '../vite.config.ts'
import { proactiveBuildOn } from '../server/proactive/switch.ts'

/** The config vite builds for `mode` (vite.config.ts exports a function of the mode). */
const configFor = (mode: string) => (viteConfig as unknown as (env: { mode: string; command: 'build'; isSsrBuild: boolean; isPreview: boolean }) => UserConfig)({ mode, command: 'build', isSsrBuild: false, isPreview: false })
/** The compiled define, as the bundle sees it. */
const testBuildOf = (mode: string) => JSON.parse(String(configFor(mode).define?.__INHOUSE_TEST_BUILD__)) as boolean
/** A wrangler config's `vars`, comments stripped (JSONC). */
function varsOf(file: string): Record<string, unknown> {
  const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/^\s*\/\/[^\n]*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  return (JSON.parse(text.replace(/,(\s*[}\]])/g, '$1')) as { vars?: Record<string, unknown> }).vars ?? {}
}

describe('PROACTIVE_ON per build', () => {
  it('the product build is off (failure 1)', () => {
    expect(testBuildOf('product')).toBe(false)
    expect(proactiveBuildOn({ testBuild: testBuildOf('product') }, varsOf('wrangler.product.jsonc'))).toBe(false)
    // Even a product build given the test build's env stays off.
    expect(proactiveBuildOn({ testBuild: testBuildOf('product') }, varsOf('wrangler.test.jsonc'))).toBe(false)
  })

  it('the test and eval builds are on (failure 2)', () => {
    expect(proactiveBuildOn({ testBuild: testBuildOf('product-test') }, varsOf('wrangler.test.jsonc'))).toBe(true)
    expect(proactiveBuildOn({ testBuild: testBuildOf('product-eval') }, varsOf('wrangler.eval.jsonc'))).toBe(true)
  })
})
