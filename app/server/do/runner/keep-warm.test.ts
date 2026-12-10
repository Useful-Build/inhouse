// App open's call (keep-warm.ts and `GET /api/me`). Ways it can fail, written down first:
//  1. `off` still reaches the Runner, or a person opening the app doesn't;
//  2. the page waits for the warm (it must be handed to `waitUntil`), or a warm that fails or a setting that isn't a mode
//     breaks the page instead of being logged by name;
//  3. a smoke check (a service, not a person) opening `/api/me` starts a container.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { meHandler } from '../../auth/me-handler.ts'
import type { HandlerContext } from '../../routes.ts'
import { DESIGN_CAN_ROWS, DESIGN_ROWS, fakeStores } from '../../testing/auth-fixtures.ts'
import { warmOnOpen } from './keep-warm.ts'

function setup(setting: string | undefined, keepWarm: () => Promise<void> = async () => {}) {
  const asked: string[] = []
  const waiting: Promise<unknown>[] = []
  const env = {
    RUNNER_KEEP_WARM: setting,
    RUNNER: { getByName: (name: string) => ({ keepWarm: () => { asked.push(name); return keepWarm() } }) },
  } as unknown as Env
  const ctx = { waitUntil: (p: Promise<unknown>) => void waiting.push(p) }
  return { asked, env, ctx, done: () => Promise.all(waiting) }
}

afterEach(() => vi.restoreAllMocks())

describe('app open keeps the first runner warm', () => {
  it('asks runner-0 on always and on-open and unset, never on off', async () => {
    for (const [setting, expected] of [['always', ['runner-0']], ['on-open', ['runner-0']], [undefined, ['runner-0']], ['off', []]] as const) {
      const s = setup(setting)
      warmOnOpen(s)
      await s.done()
      expect(s.asked, String(setting)).toEqual(expected)
    }
  })

  it('does not wait for the warm: the call is only handed to waitUntil', async () => {
    let finish = () => {}
    const s = setup('always', () => new Promise<void>(r => (finish = r)))
    warmOnOpen(s)
    expect(s.asked).toEqual(['runner-0'])
    finish()
    await s.done()
  })

  it('logs a failed warm and an unknown setting by name only, and never throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = setup('always', async () => { throw new TypeError('no capacity at 10.0.0.1') })
    warmOnOpen(failing)
    await failing.done()
    const unknown = setup('Always')
    warmOnOpen(unknown)
    await unknown.done()
    expect(unknown.asked).toEqual([])
    expect(log.mock.calls).toEqual([
      [{ event: 'keep_warm_on_open_failed', error: 'TypeError' }],
      [{ event: 'keep_warm_on_open_failed', error: 'Error' }],
    ])
  })
})

describe('GET /api/me warms for a person only', () => {
  const run = async (principal: Record<string, unknown>) => {
    const s = setup('always')
    const stores = fakeStores({ people: { member: { role: 'member' } } })
    const res = await meHandler({ rows: DESIGN_ROWS, canRows: DESIGN_CAN_ROWS })(
      { principal, requestId: 'r1', nowMs: Date.now(), stores: stores.stores, env: s.env, ctx: s.ctx } as unknown as HandlerContext)
    await s.done()
    return { status: res.status, asked: s.asked }
  }
  it('a person opening the app asks runner-0; the smoke service does not', async () => {
    const person = { kind: 'person', memberId: 'm_member', role: 'member', subject: 'member', requestId: 'r1', expMs: Date.now() + 60_000 }
    expect(await run(person)).toEqual({ status: 200, asked: ['runner-0'] })
    expect((await run({ kind: 'service', name: 'smoke', memberId: 'm_member', requestId: 'r1', expMs: Date.now() + 60_000 })).asked).toEqual([])
  })
})
