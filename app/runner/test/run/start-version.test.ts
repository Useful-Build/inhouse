// The start fields each protocol version may carry (src/server/start-version.ts). A version below the accepted ones is
// refused at the door (426) before this is read, so it's held here directly: ways it could fail, written first, are a
// start at an older version carrying a newer field that is admitted, or one carrying none that is refused.
import { describe, expect, it } from 'vitest'
import { SPEED_VERSION, TOOL_STAMP_VERSION } from '../../../shared/protocol/index.ts'
import { newerFieldsRefusal } from '../../src/server/start-version.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { runStart } from './support/root-client.ts'

const config = (over: Record<string, unknown> = {}) => ({ ...runStart({ prompt: 'echo:m:1' }), ...over }) as unknown as RunConfig

describe('newerFieldsRefusal', () => {
  it.each(['auditLate', 'storeDelta', 'keepSession', 'live'])('a start below SPEED_VERSION carrying %s is refused; at it, taken', (field) => {
    expect(newerFieldsRefusal(config({ [field]: true }), SPEED_VERSION - 1)).toBe(`a v${SPEED_VERSION - 1} start carries ${field}, which come only from v${SPEED_VERSION}`)
    expect(newerFieldsRefusal(config({ [field]: true }), SPEED_VERSION)).toBeNull()
  })

  it('a start below TOOL_STAMP_VERSION carrying toolStamp is refused; at it, taken', () => {
    const stamped = config({ toolStamp: 'a'.repeat(64) })
    expect(newerFieldsRefusal(stamped, TOOL_STAMP_VERSION - 1)).toBe(`a v${TOOL_STAMP_VERSION - 1} start carries toolStamp, which comes only from v${TOOL_STAMP_VERSION}`)
    expect(newerFieldsRefusal(stamped, TOOL_STAMP_VERSION)).toBeNull()
  })

  it('a start carrying none of them is taken at every version from SPEED_VERSION down to the oldest field', () => {
    for (let v = SPEED_VERSION; v >= 1; v--) expect(newerFieldsRefusal(config(), v), `v${v}`).toBeNull()
  })
})
