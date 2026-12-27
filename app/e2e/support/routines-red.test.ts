import { describe, expect, it } from 'vitest'
import { onlyRoutinesRed } from './routines-red.ts'

const health = (routines: string | undefined, others: { name: string; ok: boolean }[] = []) =>
  ({ signals: [{ name: 'd1', ok: true }, { name: 'routines', ok: false, ...(routines === undefined ? {} : { detail: routines }) }, ...others] })

describe('the one red the api specs excuse', () => {
  it('is a routine that failed a run', () => {
    for (const detail of ['1 last run failed', '2 failed 2+ times in 24h', '1 last run failed, 1 failed 2+ times in 24h'])
      expect(onlyRoutinesRed(health(detail)), detail).toBeNull()
  })

  it('is not a stalled scheduler or any other routines red, with or without a failed run beside it', () => {
    for (const detail of ['1 behind', '1 system missed', '1 past deadline', '1 alarms', '1 behind, 1 last run failed', '', undefined])
      expect(onlyRoutinesRed(health(detail)), String(detail)).not.toBeNull()
  })

  it('is not another signal, a green health or a body without signals', () => {
    expect(onlyRoutinesRed(health('1 last run failed', [{ name: 'egress', ok: false }]))).not.toBeNull()
    expect(onlyRoutinesRed({ signals: [{ name: 'routines', ok: true }] })).toBe('red: none')
    expect(onlyRoutinesRed({})).toBe('the body names no signals')
  })
})
