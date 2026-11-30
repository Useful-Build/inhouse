// Stage 1 M5-R (N54, Q11): the build half of Proactive mode's switch. Ways it can fail, written down first:
//  1. `PROACTIVE_ON` isn't false (a deployable build runs background work before M6's flip);
//  2. a product-shaped build (the define false) turns on because its env says `INHOUSE_TEST_BUILD`;
//  3. a test-compiled build turns on without its env's switch, or stays off with it (the test and eval builds);
//  4. the module, loaded where the define is false (this suite, as in the product build), reads on.
// build-support/proactive-switch.test.ts reads the real per-mode define and each wrangler config's vars.
import { describe, expect, it } from 'vitest'
import { PROACTIVE_ON, compiledProactiveBuild, proactiveBuildOn } from './switch.ts'

describe('PROACTIVE_ON, the build switch', () => {
  it('is false in this release (failure 1)', () => {
    expect(PROACTIVE_ON).toBe(false)
  })

  it('a product-shaped build is off whatever its env says (failure 2)', () => {
    for (const env of [{}, { INHOUSE_TEST_BUILD: '1' }, { INHOUSE_TEST_BUILD: 1 }, { INHOUSE_TEST_BUILD: 'true' }]) {
      expect(proactiveBuildOn({ testBuild: false }, env), JSON.stringify(env)).toBe(false)
    }
  })

  it('a test-compiled build is on only with its env\'s "1" (failure 3)', () => {
    expect(proactiveBuildOn({ testBuild: true }, { INHOUSE_TEST_BUILD: '1' })).toBe(true)
    for (const env of [{}, { INHOUSE_TEST_BUILD: '0' }, { INHOUSE_TEST_BUILD: 1 }, { INHOUSE_TEST_BUILD: '' }]) {
      expect(proactiveBuildOn({ testBuild: true }, env), JSON.stringify(env)).toBe(false)
    }
  })

  it('reads the compiled define: false here, as in the product build, so off (failure 4)', () => {
    expect(compiledProactiveBuild()).toEqual({ testBuild: false })
    expect(proactiveBuildOn(compiledProactiveBuild(), { INHOUSE_TEST_BUILD: '1' })).toBe(false)
  })
})
