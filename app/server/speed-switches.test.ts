// The speed switches (speed-switches.ts): every switch on by default, the runner's env names and values, and the
// keep-warm setting read strictly (a typo is a config error, never a quiet default).
import { describe, expect, it } from 'vitest'
import { RUNNER_KEEP_WARM_DEFAULT, SPEED_SWITCHES, runnerKeepWarm, runnerSwitchEnv } from './speed-switches.ts'

describe('the speed switches', () => {
  it('are all on, and the container gets each runner switch as 1 or 0 under its env name', () => {
    expect(Object.values(SPEED_SWITCHES).every(on => on)).toBe(true)
    expect(runnerSwitchEnv()).toEqual({ INHOUSE_STREAM_LIVE: '1', INHOUSE_AUDIT_BACKGROUND: '1', INHOUSE_SESSION_KEEP: '1', INHOUSE_SESSION_PRESTART: '1', INHOUSE_STORE_DELTA_CHECK: '1' })
    expect(runnerSwitchEnv({ ...SPEED_SWITCHES, SESSION_KEEP: false })).toMatchObject({ INHOUSE_SESSION_KEEP: '0', INHOUSE_STREAM_LIVE: '1' })
  })

  it('RUNNER_KEEP_WARM: unset is always; a known mode is itself; anything else throws', () => {
    expect(RUNNER_KEEP_WARM_DEFAULT).toBe('always')
    expect(runnerKeepWarm(undefined)).toBe('always')
    expect(runnerKeepWarm('')).toBe('always')
    for (const m of ['always', 'on-open', 'off'] as const) expect(runnerKeepWarm(m)).toBe(m)
    expect(() => runnerKeepWarm('Always')).toThrow('RUNNER_KEEP_WARM must be one of always, on-open, off')
  })
})

describe('HUB_PRELOAD_READS', () => {
  it('ships off, so no listed tool carries _meta until the paid eval has measured it', async () => {
    const { HUB_PRELOAD_READS } = await import('./speed-switches.ts')
    expect(HUB_PRELOAD_READS).toBe(false)
  })
})
