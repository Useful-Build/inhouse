// @vitest-environment jsdom
// The guarded redirect to a sign-in page. Ways it could mislead, written first: it leaves for a page that isn't https, for a host other
// than the one the connection named, or for one that disagrees with its own address; or it keeps the connection's id after a refusal.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail } from '../../../agent/types'

const fake = vi.hoisted(() => ({ startSignIn: vi.fn(), leave: vi.fn() }))
vi.mock('../../../agent', () => ({ agent: { connections: { startSignIn: fake.startSignIn } } }))
vi.mock('./leave', () => ({ leaveFor: fake.leave }))
import { leaveToSignIn } from './signin'
import { rememberDialogReturn, takeDialogReturn, takePending } from './pending'

const DEST = { mcp: 'https://mcp.larkdesk.example/mcp', metadata: [], issuer: 'https://login.larkdesk.example', authorize: 'https://login.larkdesk.example/authorize', token: 'https://login.larkdesk.example/token', registration: null, revoke: null }
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:larkdesk', slug: 'larkdesk', name: 'Larkdesk', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: DEST,
  era: null, settings: {}, trusted: false, paused: false, state: 'live', list: null, ...o,
})
const start = (authorizeUrl: string, host: string) => fake.startSignIn.mockResolvedValue({ authorizeUrl, host, expiresAt: { iso: '', ms: 0 } })

beforeEach(() => { fake.startSignIn.mockReset(); fake.leave.mockReset(); sessionStorage.clear() })

describe('leaveToSignIn', () => {
  test('leaves for the named host over https, with the connection remembered for the way back', async () => {
    start('https://login.larkdesk.example/authorize?state=s', 'login.larkdesk.example')
    expect(await leaveToSignIn(conn())).toBe('left')
    expect(fake.leave).toHaveBeenCalledWith('https://login.larkdesk.example/authorize?state=s')
    expect(takePending()).toBe('larkdesk')
  })

  test.each([
    ['a page that is not https', 'http://login.larkdesk.example/authorize', 'login.larkdesk.example'],
    ['another host than the connection named', 'https://evil.example/authorize', 'evil.example'],
    ['a host that disagrees with its own address', 'https://login.larkdesk.example/authorize', 'evil.example'],
    ['no address at all', 'not a url', 'login.larkdesk.example'],
  ])('never leaves for %s, and remembers nothing', async (_, url, host) => {
    start(url, host)
    const onLeave = vi.fn()
    expect(await leaveToSignIn(conn(), onLeave)).toBe('refused')
    expect(fake.leave).not.toHaveBeenCalled()
    expect(onLeave).not.toHaveBeenCalled()
    expect(takePending()).toBeNull()
  })

  test('says it is leaving just before it leaves, and not when the start fails', async () => {
    start('https://login.larkdesk.example/authorize', 'login.larkdesk.example')
    const onLeave = vi.fn(() => expect(fake.leave).not.toHaveBeenCalled())
    expect(await leaveToSignIn(conn(), onLeave)).toBe('left')
    expect(onLeave).toHaveBeenCalledOnce()
    fake.startSignIn.mockRejectedValue(new Error('refused'))
    const never = vi.fn()
    await expect(leaveToSignIn(conn(), never)).rejects.toThrow('refused')
    expect(never).not.toHaveBeenCalled()
  })

  test('a connection with no sign-in destinations is never left for', async () => {
    start('https://login.larkdesk.example/authorize', 'login.larkdesk.example')
    expect(await leaveToSignIn(conn({ destinations: null }))).toBe('refused')
    expect(fake.leave).not.toHaveBeenCalled()
  })
})

describe('the return to the connect dialog', () => {
  test('a sign-in the dialog started returns to it once, and only for its own connection', () => {
    rememberDialogReturn('larkdesk')
    expect(takeDialogReturn('larkdesk')).toBe(true)
    expect(takeDialogReturn('larkdesk'), 'read once').toBe(false)
    rememberDialogReturn('larkdesk')
    expect(takeDialogReturn('kestreldesk'), 'another connection lands on its page').toBe(false)
    expect(takeDialogReturn('larkdesk'), 'the mark is taken by any read').toBe(false)
  })
  test('a sign-in started without the dialog (the tool page\'s) drops a mark an earlier one left, so its return goes to the tool page', async () => {
    start('https://login.larkdesk.example/authorize?x=1', 'login.larkdesk.example')
    rememberDialogReturn('larkdesk')
    expect(await leaveToSignIn(conn())).toBe('left')
    expect(takeDialogReturn('larkdesk')).toBe(false)
    // The dialog's own sign-in sets it again as it leaves.
    expect(await leaveToSignIn(conn(), () => rememberDialogReturn('larkdesk'))).toBe('left')
    expect(takeDialogReturn('larkdesk')).toBe(true)
  })
})
