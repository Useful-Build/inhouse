// The sign-in return: a closed list of lines (never the address's text), the key a route can name, and every other address
// ignored. Ways it can fail: a code echoed into the toast, a path that isn't the Tools one taken for a return, `connected`
// with anything but 1 taken as success.
import { describe, expect, test } from 'vitest'
import { parseConnectReturn, parseSlackArrival } from './connect-return'
import { returnLine } from './connect/return-words'

/** The toast a refused return shows where it lands outside the dialog. */
const toast = (path: string, search: string) => returnLine(parseConnectReturn(path, search)!.error!)

describe('parseConnectReturn', () => {
  test('a success names its tool', () => {
    expect(parseConnectReturn('/tools/slack', '?connected=1')).toEqual({ key: 'slack', text: 'The tool is connected.', ok: true, error: null })
    expect(parseConnectReturn('/tools/slack/', '?connected=1')?.key).toBe('slack')
  })
  test('a tool connected by address comes back as `mcp`: signed in, not yet connected, and its errors read as any other', () => {
    expect(parseConnectReturn('/tools/mcp', '?connected=1')).toEqual({ key: 'mcp', text: 'Signed in.', ok: true, error: null })
    // A failure carries no line of its own: its toast loads with the return's words, the same for every tool.
    expect(parseConnectReturn('/tools/mcp', '?connect_error=scope_mismatch')).toMatchObject({ key: 'mcp', ok: false, text: null })
    expect(toast('/tools/mcp', '?connect_error=scope_mismatch')).toBe(toast('/tools/slack', '?connect_error=scope_mismatch'))
    expect(toast('/tools/mcp', '?connect_error=state_invalid')).toBe('That sign-in link expired before it came back. Try signing in again.')
    expect(parseConnectReturn('/tools/slack', '?connected=1')?.text).toBe('The tool is connected.')
  })
  test('a failure carries its code and a listed-shape reason for the connect page; anything else shaped otherwise is dropped', () => {
    expect(parseConnectReturn('/tools/mcp', '?connect_error=connect_refused&connect_reason=list_unreadable')!.error).toEqual({ code: 'connect_refused', reason: 'list_unreadable' })
    expect(parseConnectReturn('/tools/mcp', '?connect_error=connect_refused')!.error).toEqual({ code: 'connect_refused', reason: null })
    expect(parseConnectReturn('/tools/mcp', '?connect_error=connect_refused&connect_reason=%3Cb%3E')!.error).toEqual({ code: 'connect_refused', reason: null })
    expect(parseConnectReturn('/tools/mcp', '?connect_error=Bad%20Code')!.error).toEqual({ code: 'unknown', reason: null })
    expect(parseConnectReturn('/tools/mcp', '?connected=1')!.error).toBeNull()
  })
  test("the login server's own error comes along only bounded: a plain code, a description of RFC 6749 characters cut to 300", () => {
    const error = (search: string) => parseConnectReturn('/tools/mcp', `?connect_error=connect_refused${search}`)!.error
    expect(error('&connect_vendor_error=invalid_request&connect_vendor_detail=The+redirect_uri+is+not+registered.')).toEqual({ code: 'connect_refused', reason: null, vendor: { error: 'invalid_request', description: 'The redirect_uri is not registered.' } })
    expect(error('&connect_vendor_error=access_denied')!.vendor).toEqual({ error: 'access_denied', description: null })
    expect(error(`&connect_vendor_error=x&connect_vendor_detail=${'b'.repeat(400)}`)!.vendor!.description).toBe('b'.repeat(300))
    expect(error('&connect_vendor_error=x&connect_vendor_detail=%22quoted%22')!.vendor).toEqual({ error: 'x', description: null })
    expect(error('&connect_vendor_error=%3Cb%3E&connect_vendor_detail=words')!.vendor).toBeUndefined()
    expect(error('&connect_vendor_detail=words')!.vendor).toBeUndefined()
  })

  test('each listed code has its line', () => {
    const line = (code: string) => toast('/tools/slack', `?connect_error=${code}`)
    expect(line('state_invalid')).toBe('That sign-in link expired before it came back. Try signing in again.')
    expect(line('workspace_mismatch')).toBe("That's a different workspace from the one this connector is connected to. Try signing in again.")
    expect(line('scope_mismatch')).toBe('The tool gave Inhouse different permissions than the ones it needs. Sign in again and allow what the tool asks for.')
    expect(line('connect_refused')).toBe("The tool didn't finish the sign-in. It may have been cancelled on the tool's page. Try signing in again.")
    expect(line('connect_stale')).toBe('Something changed here while you signed in. Try signing in again.')
    expect(line('rate_limited')).toBe('There were too many sign-ins in a short time. Wait a few minutes, then sign in again.')
    expect(line('internal')).toBe('Something went wrong in Inhouse while signing in. Wait a minute, then sign in again.')
  })
  test('any other code, listed or not, gets the plain line and is never echoed', () => {
    for (const code of ['made_up', 'ok', 'toString', '__proto__', encodeURIComponent('<b>hi</b>')]) {
      expect(toast('/tools/slack', `?connect_error=${code}`), code).toBe('Something went wrong while signing in. Try signing in again.')
    }
  })
  test('/tools with an error names no tool; /tools with a success is not a return', () => {
    expect(parseConnectReturn('/tools', '?connect_error=state_invalid')).toEqual({ key: null, text: null, ok: false, error: { code: 'state_invalid', reason: null } })
    expect(parseConnectReturn('/tools', '?connected=1')).toBeNull()
  })
  test('other paths and queries are not returns', () => {
    expect(parseConnectReturn('/', '?connected=1')).toBeNull()
    expect(parseConnectReturn('/chats/tools', '?connected=1')).toBeNull()
    expect(parseConnectReturn('/tools/slack', '')).toBeNull()
    expect(parseConnectReturn('/tools/slack', '?connected=2')).toBeNull()
    expect(parseConnectReturn('/tools/Slack%20x', '?connected=1')).toBeNull()
    expect(parseConnectReturn('/tools/a/b', '?connected=1')).toBeNull()
  })
})

describe('parseSlackArrival', () => {
  test("the private link in Slack and Slack's sign-in back are its page's, with how linking ended when it did; no other path is", () => {
    expect(parseSlackArrival('/tools/slack', '')).toEqual({ outcome: null })
    expect(parseSlackArrival('/tools/slack/', '?slack_link=taken')).toEqual({ outcome: 'taken' })
    for (const path of ['/', '/tools', '/tools/slack/x', '/tools/stripe']) expect(parseSlackArrival(path, '?slack_link=linked'), path).toBeNull()
  })
})
