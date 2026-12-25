// The tools menu's Reconnect reuses the tool page's own start: a built-in tool's connect call, or a connection's read
// then guarded sign-in. Ways it could break: it invents its own start, skips the https/host guard, or loses the way to
// the connect dialog when the login server needs the team's own app.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import type { ConnectionDetail } from '../../agent/types'

const fake = vi.hoisted(() => ({ connectTool: vi.fn(), read: vi.fn(), startSignIn: vi.fn(), leave: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: { connectTool: fake.connectTool, connections: { read: fake.read, startSignIn: fake.startSignIn } },
}))
vi.mock('./connect/leave', () => ({ leaveFor: fake.leave }))
const { CONNECT_FAILED, connectTool, reconnectConnection } = await import('./reconnect')

const conn = (over: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:notes', slug: 'notes', name: 'Notes', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null,
  destinations: { mcp: 'https://mcp.notes.example/mcp', metadata: [], issuer: 'https://login.notes.example', authorize: 'https://login.notes.example/authorize', token: 'https://login.notes.example/token', registration: null, revoke: null },
  era: null, settings: {}, trusted: false, paused: false, state: 'sign_in_again', list: null, ...over,
})
const start = (authorizeUrl: string, host: string) => fake.startSignIn.mockResolvedValue({ authorizeUrl, host, expiresAt: { iso: '', ms: 0 } })

beforeEach(() => { for (const f of [fake.connectTool, fake.read, fake.startSignIn, fake.leave]) f.mockReset(); sessionStorage.clear() })

describe('reusing the tool pages\' sign-in start', () => {
  test('a built-in tool calls connectTool, says when the address is the demo\'s own, and leaves for an https address', async () => {
    const say = vi.fn()
    fake.connectTool.mockResolvedValueOnce({ authorizeUrl: '/tools/klaviyo?connected=1' })
    expect(await connectTool('klaviyo', 'Reconnect', say)).toBe(false)
    expect(say).toHaveBeenCalledWith("Reconnect isn't connected in this demo.", 'brief')
    fake.connectTool.mockResolvedValueOnce({ authorizeUrl: 'https://login.klaviyo.example/authorize' })
    expect(await connectTool('klaviyo', 'Reconnect', say)).toBe(true)
    expect(fake.leave).toHaveBeenCalledWith('https://login.klaviyo.example/authorize')
    // An address that isn't https: a failure, said for as long as an error shows, and the browser stays.
    fake.leave.mockReset()
    fake.connectTool.mockResolvedValueOnce({ authorizeUrl: 'http://login.klaviyo.example/authorize' })
    expect(await connectTool('klaviyo', 'Reconnect', say)).toBe(false)
    expect(say).toHaveBeenLastCalledWith(CONNECT_FAILED, 'error')
    expect(fake.leave).not.toHaveBeenCalled()
  })

  test('a connection reads its record, then leaves only for the host it named; a refusal or failed start is reported', async () => {
    fake.read.mockResolvedValue(conn())
    start('https://login.notes.example/authorize', 'login.notes.example')
    expect(await reconnectConnection({ id: 'mcp:notes', state: 'sign_in_again', path: 'signin', trusted: false, changed: 0 })).toEqual({ kind: 'left' })
    expect(fake.leave).toHaveBeenCalledWith('https://login.notes.example/authorize')
    start('https://evil.example/authorize', 'evil.example')
    expect(await reconnectConnection({ id: 'mcp:notes', state: 'sign_in_again', path: 'signin', trusted: false, changed: 0 })).toEqual({ kind: 'refused' })
    fake.read.mockRejectedValueOnce(new Error('gone'))
    expect(await reconnectConnection({ id: 'mcp:notes', state: 'sign_in_again', path: 'signin', trusted: false, changed: 0 })).toEqual({ kind: 'failed' })
  })

  test('a sign-in that also goes to another host doesn\'t leave from here: it returns its slug, for the connect dialog to name the host', async () => {
    const d = conn().destinations!
    for (const destinations of [
      { ...d, token: 'https://tokens.example.net/token' },
      { ...d, issuer: 'https://login.microsoftonline.com/x', authorize: 'https://login.microsoftonline.com/x/authorize', token: 'https://login.microsoftonline.com/x/token' },
    ]) {
      fake.read.mockResolvedValue(conn({ destinations }))
      expect(await reconnectConnection({ id: 'mcp:notes', state: 'sign_in_again', path: 'signin', trusted: false, changed: 0 })).toEqual({ kind: 'ask-host', slug: 'notes' })
    }
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.leave).not.toHaveBeenCalled()
  })

  test('a login server that needs the team\'s own app returns its slug for the connect dialog', async () => {
    fake.read.mockResolvedValue(conn())
    fake.startSignIn.mockRejectedValue(new AgentError('invalid', 'needs app', { reason: 'no_client' }))
    expect(await reconnectConnection({ id: 'mcp:notes', state: 'sign_in_again', path: 'signin', trusted: false, changed: 0 })).toEqual({ kind: 'needs-app', slug: 'notes' })
  })
})
