import { describe, expect, it } from 'vitest'
import { withStepUpScopes } from './flow'

// The step-up rule on its own (flow.test.ts drives it through a sign-in): a 403's remembered scopes are always asked.
describe('step-up: the scopes a refused call named', () => {
  it('the scopes a call was refused for are always asked: the server\'s give way at the end past 40', () => {
    const forty = Array.from({ length: 40 }, (_, i) => `s${i}`)
    expect(withStepUpScopes(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c'])
    const full = withStepUpScopes(forty, ['x:write', 's0'])
    expect(full).toHaveLength(40)
    expect(full.slice(-1)).toEqual(['x:write'])
    expect(full).toContain('s0')
    expect(withStepUpScopes([], ['bad scope', 'ok'])).toEqual(['ok'])
  })
})
