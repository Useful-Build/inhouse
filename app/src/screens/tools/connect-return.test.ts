// The sign-in return: a closed list of lines (never the address's text), the key a route can name, and every other address
// ignored. Ways it can fail: a code echoed into the toast, a path that isn't the Tools one taken for a return, `connected`
// with anything but 1 taken as success.
import { describe, expect, test } from 'vitest'
import { parseConnectReturn } from './connect-return'

describe('parseConnectReturn', () => {
  test('a success names its tool', () => {
    expect(parseConnectReturn('/tools/slack', '?connected=1')).toEqual({ key: 'slack', text: 'The tool is connected.', ok: true, error: null })
    expect(parseConnectReturn('/tools/slack/', '?connected=1')?.key).toBe('slack')
  })
  test('a tool connected by address comes back as `mcp`: signed in, not yet connected, and its errors read as any other', () => {
    expect(parseConnectReturn('/tools/mcp', '?connected=1')).toEqual({ key: 'mcp', text: 'Signed in.', ok: true, error: null })
    // A sign-in that granted less than was asked says to sign in again; the same code on Slack keeps its own line.
    expect(parseConnectReturn('/tools/mcp', '?connect_error=scope_mismatch')).toMatchObject({ key: 'mcp', ok: false, text: "The sign-in didn't give the tool all that it needs. Sign in again." })
    expect(parseConnectReturn('/tools/slack', '?connect_error=scope_mismatch')!.text).toMatch(/permissions don't match/)
    expect(parseConnectReturn('/tools/mcp', '?connect_error=state_invalid')).toMatchObject({ key: 'mcp', ok: false, text: 'That sign-in link has expired. Start the connection again.' })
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
    const line = (code: string) => parseConnectReturn('/tools/slack', `?connect_error=${code}`)?.text
    expect(line('state_invalid')).toBe('That sign-in link has expired. Start the connection again.')
    expect(line('workspace_mismatch')).toBe("That's a different Slack workspace. Sign in to the brand's workspace.")
    expect(line('scope_mismatch')).toBe("The app's permissions don't match what we asked for. Check the app's scopes, then reconnect.")
    expect(line('connect_refused')).toBe("The connection was declined. Start it again when you're ready.")
    expect(line('connect_stale')).toBe('Something changed while you signed in. Start the connection again.')
  })
  test('any other code, listed or not, gets the plain line and is never echoed', () => {
    for (const code of ['rate_limited', 'internal', 'toString', '__proto__', encodeURIComponent('<b>hi</b>')]) {
      const r = parseConnectReturn('/tools/slack', `?connect_error=${code}`)
      expect(r?.text, code).toBe("We couldn't connect the tool. Try again.")
    }
  })
  test('/tools with an error names no tool; /tools with a success is not a return', () => {
    expect(parseConnectReturn('/tools', '?connect_error=state_invalid')).toEqual({ key: null, text: 'That sign-in link has expired. Start the connection again.', ok: false, error: { code: 'state_invalid', reason: null } })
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
