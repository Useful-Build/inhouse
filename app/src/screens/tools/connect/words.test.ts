// What the connect screens say when something is refused. Ways it could break, written first:
//  - a reason on the fixed list reaches the screen as nothing, or as another reason's sentence, or with the server's words;
//  - a refusal that names no reason shows text from the server or the error (a message, a stack, an address);
//  - the same code reads the same at every step when it shouldn't (a refused name at prepare, a conflict at confirm);
//  - "Copy details" carries a path, a key or a login;
//  - a tool the hub left out shows no reason, another reason's, or a sentence that reads as the tool's own words.
import { describe, expect, test } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import type { ConnectReasonCode } from '../../../../shared/connect-reasons'
import { AgentError } from '../../../agent/types'
import type { ErrorReason } from '../../../agent/types'
import { ToolRefusalSchema } from '../../../../shared/contract/connections'
import { detailsText, noticeOf, noticeOfReason, notStoredText, refusalText } from './words'
import { RETURN_WORDS, returnLine, returnNoticeOf } from './return-words'
import { ConnectOutcomeSchema } from '../../../../shared/contract/audit'
import type { Where } from './words'

const WHERE: Where[] = ['detect', 'prepare', 'signin', 'credential', 'confirm', 'load', 'tools', 'connector']
const REASONS = Object.keys(CONNECT_REASON_TEXT) as ConnectReasonCode[]

describe('a reason on the fixed list', () => {
  test('each shows its own sentence and short name at every step, and the sentences are the list\'s (the control: a code off the list shows none of them)', () => {
    for (const at of WHERE) for (const reason of REASONS) {
      const n = noticeOf(new AgentError('invalid', 'Server said: leak https://x.example/secret', { reason }), at)
      expect(n.text, `${at} ${reason}`).toBe(CONNECT_REASON_TEXT[reason])
      expect(n.reason).toBe(reason)
      expect(JSON.stringify(n)).not.toContain('leak')
    }
    const off = noticeOf(new AgentError('invalid', 'Server said: leak', { reason: 'not_a_reason' as ErrorReason }), 'detect')
    expect(off.reason).toBeNull()
    expect(Object.values(CONNECT_REASON_TEXT)).not.toContain(off.text)
    expect(off.text).not.toContain('leak')
  })
  test('a detect answer that refuses (blocked) shows its reason\'s sentence; none, or one off the list, shows a plain line and no reason', () => {
    expect(noticeOfReason('firewall_page', 'detect')).toMatchObject({ text: CONNECT_REASON_TEXT.firewall_page, reason: 'firewall_page' })
    for (const odd of [null, 'who_knows', 'x'.repeat(70)]) expect(noticeOfReason(odd, 'detect')).toMatchObject({ text: "We couldn't reach the tool.", reason: null })
  })
  test('every sentence has advice or says it needs none, and no advice carries a dash or an exclamation mark', () => {
    for (const reason of REASONS) {
      const n = noticeOf(new AgentError('invalid', 'x', { reason }), 'detect')
      expect(n.advice === null || n.advice.length > 10, reason).toBe(true)
      expect(`${n.text} ${n.advice ?? ''}`, reason).not.toMatch(/[—–!]/)
    }
  })
  test("a list that fails once signed in says what to try there, never to check the address; before a sign-in it still points at the address", () => {
    const CHECK = "Check the address against the tool's docs, or ask its team for its connection address."
    const signedIn = {
      list_unreadable: "Try again in a moment. If it keeps failing, the tool's team needs to fix its list.",
      server_refused: 'Check that your account at the tool may connect to Inhouse (some tools need an admin to turn it on), then try again.',
      version_unsupported: "There's nothing to change on your side. Try again once the tool or Inhouse is updated.",
    } as const
    for (const [reason, advice] of Object.entries(signedIn) as [keyof typeof signedIn, string][]) {
      for (const at of ['tools', 'confirm', 'load'] as const) expect(noticeOf(new AgentError('invalid', 'x', { reason }), at).advice, `${at} ${reason}`).toBe(advice)
      expect(returnNoticeOf('connect_refused', reason, 'Klaviyo').advice, reason).toBe(advice)
      for (const at of ['detect', 'prepare', 'signin'] as const) expect(noticeOf(new AgentError('invalid', 'x', { reason }), at).advice, `${at} ${reason}`).toBe(CHECK)
      expect(noticeOfReason(reason, 'detect').advice).toBe(CHECK)
      expect(advice).not.toMatch(/[—–!]/)
    }
  })
  test("a vendor deferred for later reads as not available yet, calm, with somewhere to go: never as asking the tool's team", () => {
    const n = noticeOf(new AgentError('invalid', 'x', { reason: 'not_approved' }), 'detect')
    expect(n).toMatchObject({ text: "This tool isn't available in Inhouse yet.", advice: "It's on our list for later. You can connect any other tool now.", reason: 'not_approved' })
    // Nothing went wrong: a calm heading, never "We couldn't check that address", from an error or an answer alike.
    expect(n).toMatchObject({ title: "This tool isn't available yet", calm: true })
    expect(noticeOfReason('not_approved', 'detect')).toMatchObject({ title: "This tool isn't available yet", calm: true })
    expect(noticeOf(new AgentError('invalid', 'x', { reason: 'not_mcp' }), 'detect')).not.toHaveProperty('calm')
    expect(`${n.text} ${n.advice}`).not.toMatch(/team|ask|approved/i)
  })
})

describe('a refusal with no reason', () => {
  test('a route not built and each code have one fixed sentence; the message of the error is never shown for a code with its own', () => {
    expect(noticeOf(new AgentError('unavailable', 'x', { reason: 'not_built' }), 'signin').text).toBe("Signing in from here isn't ready yet.")
    expect(noticeOf(new AgentError('unavailable', 'x', { reason: 'not_built' }), 'connector').text).toBe("This deployment doesn't carry that connector.")
    expect(noticeOf(new AgentError('unavailable', 'x', { reason: 'not_built' }), 'prepare').text).toBe("That part isn't ready yet.")
    expect(noticeOf(new AgentError('forbidden', 'raw words'), 'prepare').text).toBe('Only admins can connect tools.')
    expect(noticeOf(new AgentError('not_found', 'raw words'), 'load').text).toBe("We can't find that connection. It may have been removed.")
    expect(noticeOf(new AgentError('conflict', 'raw words'), 'confirm').text).toBe("The tool's list changed while you were reviewing it. It's been read again.")
    expect(noticeOf(new AgentError('conflict', 'raw words'), 'prepare').text).toBe('Someone changed this first. Read it again and try once more.')
    expect(noticeOf(new AgentError('invalid', 'raw words'), 'prepare').text).toBe("We couldn't set that up. Check the name and the address, then try again.")
    expect(noticeOf(new AgentError('invalid', 'raw words'), 'connector').text).toBe("We couldn't set that up. Check the name, then try again.")
    expect(noticeOf(new AgentError('invalid', 'raw words'), 'credential').text).toBe("That isn't allowed. Check it and try again.")
  })
  test('the client\'s own fixed words come through for a network or server failure; anything that isn\'t an AgentError is a plain failure and shows nothing it carries', () => {
    expect(noticeOf(new AgentError('offline', "You're offline. Check your connection and try again."), 'detect').text).toBe("You're offline. Check your connection and try again.")
    expect(noticeOf(new Error('TypeError at https://x.example/key=abc'), 'detect').text).toBe('Something went wrong. Try again.')
    expect(noticeOf('a string', 'detect').text).toBe('Something went wrong. Try again.')
    expect(noticeOf(null, 'signin').reason).toBeNull()
  })
  test("a read that times out or gets a 5xx says Inhouse wasn't reached, never that something wasn't saved; a write keeps the client's line", () => {
    const unavailable = new AgentError('unavailable', "We couldn't save that. Try again in a moment.")
    for (const at of ['detect', 'tools', 'load'] as const) expect(noticeOf(unavailable, at).text, at).toBe("We couldn't reach Inhouse. Try again in a moment.")
    for (const at of ['prepare', 'signin', 'credential', 'confirm', 'connector'] as const) expect(noticeOf(unavailable, at).text, at).toBe("We couldn't save that. Try again in a moment.")
  })
  test('each step has its own title', () => {
    expect(new Set(WHERE.map(w => noticeOf(null, w).title)).size).toBe(WHERE.length)
  })
})

describe('a sign-in that came back refused', () => {
  test('names the tool, says why from the fixed lists (a listed reason first) and what to do; never the code or reason off the lists', () => {
    expect(returnNoticeOf('connect_refused', 'list_unreadable', 'Customer.io')).toMatchObject({ title: "Customer.io didn't connect", text: CONNECT_REASON_TEXT.list_unreadable, reason: 'list_unreadable' })
    expect(returnNoticeOf('connect_refused', null, 'Mailchimp')).toMatchObject({ text: "Mailchimp didn't finish the sign-in. It may have been cancelled on Mailchimp's page.", advice: 'Try signing in again.', reason: null })
    expect(returnNoticeOf('scope_mismatch', null, 'Slack').advice).toBe('Sign in again and allow what Slack asks for.')
    const odd = returnNoticeOf('made_up', 'made_up_too', 'Airtable')
    expect(odd).toMatchObject({ text: 'Something went wrong while signing in.', reason: null })
    expect(JSON.stringify(odd)).not.toContain('made_up')
  })
  test('every outcome but ok has its own sentence and a next step, in the dialog and in the toast (the control: an off-list code reads as the plain line)', () => {
    const outcomes = ConnectOutcomeSchema.options.filter(o => o !== 'ok')
    const plain = returnNoticeOf('made_up', null, 'Airtable').text
    const texts = outcomes.map(code => {
      expect(Object.hasOwn(RETURN_WORDS, code), `${code} has no sentence`).toBe(true)
      const n = returnNoticeOf(code, null, 'Airtable')
      expect(n.text, code).not.toBe(plain)
      expect(n.advice?.length ?? 0, code).toBeGreaterThan(10)
      expect(`${n.title} ${n.text} ${n.advice ?? ''}`, code).not.toMatch(/[—–!_]/)
      const line = returnLine({ code, reason: null })
      expect(line, code).toMatch(/^[A-Z]/)
      expect(line, code).toContain(n.advice!.replaceAll('Airtable', 'the tool'))
      return n.text
    })
    expect(new Set(texts).size).toBe(outcomes.length)
    expect(Object.keys(RETURN_WORDS).sort()).toEqual([...outcomes].sort())
  })
  test('says what to do for the codes a person retries into: wait, fix something, or ask the team', () => {
    expect(returnNoticeOf('upstream_unavailable', null, 'Notion')).toMatchObject({ text: "We couldn't reach Notion.", advice: 'Wait a minute, then sign in again.' })
    expect(returnNoticeOf('needs_key', null, 'Notion').advice).toBe("Add a new key on the tool's page.")
    expect(returnNoticeOf('client_fault', null, 'Notion')).toMatchObject({ text: "Notion's login server turned Inhouse away.", advice: "Ask the tool's team, or check its docs for another way to connect." })
    expect(returnLine({ code: 'connect_refused', reason: null })).toBe("The tool didn't finish the sign-in. It may have been cancelled on the tool's page. Try signing in again.")
    expect(returnLine({ code: 'connect_refused', reason: 'list_unreadable' })).toBe(`${CONNECT_REASON_TEXT.list_unreadable} Try again in a moment. If it keeps failing, the tool's team needs to fix its list.`)
    expect(returnLine({ code: 'unknown', reason: null })).toBe('Something went wrong while signing in. Try signing in again.')
  })
})

describe("a connection route's hub refusal the server names by the hub's code", () => {
  const HUB_REASONS = ['paused', 'not_configured', 'definition_changed', 'scope_mismatch', 'key_unavailable', 'write_refused', 'state_invalid', 'workspace_mismatch', 'needs_key', 'needs_input', 'leak', 'client_fault'] as const
  test('each has its own sentence and a next step at every step, never the server\'s words (the control: no reason keeps the code\'s line)', () => {
    for (const at of WHERE) {
      const texts = HUB_REASONS.map(reason => {
        const n = noticeOf(new AgentError('unknown', 'Server said: leak', { reason }), at)
        expect(n.advice?.length ?? 0, `${at} ${reason}`).toBeGreaterThan(10)
        expect(`${n.text} ${n.advice ?? ''}`).not.toMatch(/[—–!]|Server said/)
        return n.text
      })
      expect(new Set(texts).size, at).toBe(HUB_REASONS.length)
    }
    expect(noticeOf(new AgentError('conflict', 'x', { reason: 'paused' }), 'confirm')).toMatchObject({ text: 'This tool is paused.', advice: "Resume it on the tool's page, then try again." })
    expect(noticeOf(new AgentError('conflict', 'x'), 'load').text).toBe('Someone changed this first. Read it again and try once more.')
  })
})

describe('Copy details', () => {
  test('is the title, the sentence, the short reason, the host and the time, and nothing that could hold a path, key or login', () => {
    const n = noticeOf(new AgentError('invalid', 'x', { reason: 'firewall_page' }), 'detect')
    const text = detailsText(n, 'mcp.kestreldesk.com', 'today at 10:41 AM')
    expect(text).toBe(["We couldn't check that address", CONNECT_REASON_TEXT.firewall_page, 'Reason: firewall_page', 'Host: mcp.kestreldesk.com', 'When: today at 10:41 AM'].join('\n'))
    expect(detailsText(noticeOf(null, 'detect'), null, 'now')).toBe(["We couldn't check that address", 'Something went wrong. Try again.', 'When: now'].join('\n'))
  })

  test("carries what the login server said on a refused sign-in, there alone: never in the notice's title, sentence or advice", () => {
    const n = returnNoticeOf('connect_refused', null, 'Xero', { error: 'invalid_request', description: 'The redirect_uri is not registered for this client.' })
    expect([n.title, n.text, n.advice].join(' ')).not.toMatch(/invalid_request|redirect_uri/)
    expect(detailsText(n, 'login.xero.com', 'now')).toBe([
      "Xero didn't connect", "Xero didn't finish the sign-in. It may have been cancelled on Xero's page.",
      'Xero said: invalid_request (The redirect_uri is not registered for this client.)', 'Host: login.xero.com', 'When: now',
    ].join('\n'))
    expect(returnNoticeOf('connect_refused', 'list_unreadable', 'Stripe', { error: 'access_denied', description: null }).said).toBe('Stripe said: access_denied')
    expect(returnNoticeOf('connect_refused', null, 'Stripe').said).toBeUndefined()
  })
})

describe('a tool the hub left out', () => {
  test('every reason has its own sentence of ours, each saying we can\'t use the tool and why; none carries a dash or an exclamation mark', () => {
    const lines = ToolRefusalSchema.options.map(why => refusalText(why))
    expect(new Set(lines).size).toBe(ToolRefusalSchema.options.length)
    for (const line of lines) {
      expect(line).toMatch(/^We can't use this tool\. [A-Z][^.]+\.$/)
      expect(line).not.toMatch(/[—–!]/)
    }
    expect(refusalText('name')).toBe("We can't use this tool. Its name is too long or has characters a tool name can't have.")
    expect(refusalText('schema_too_large')).toBe("We can't use this tool. What it can be given is larger than we can read.")
  })
  test('one left out before reasons were kept says only that', () => {
    expect(refusalText(null)).toBe("We can't use this tool as it's written.")
    expect(refusalText(undefined)).toBe("We can't use this tool as it's written.")
  })
  test('the tools past what a connection holds are counted, one or many', () => {
    expect(notStoredText(1)).toBe("1 more tool isn't shown. One connection holds up to 500 tools, fewer when their descriptions and inputs are long.")
    expect(notStoredText(47)).toBe("47 more tools aren't shown. One connection holds up to 500 tools, fewer when their descriptions and inputs are long.")
  })
})

describe('plain words', () => {
  // The words a person reads never lean on protocol names: "MCP" appears only as the gloss after a plain phrase, and
  // scopes, token or sign-out addresses, registration and login servers are said as what they mean to the person.
  const JARGON = [/\bMCP\b(?! server\))(?!\))/, /\bscopes?\b/i, /\btoken address/i, /\bregistration\b/i, /\bsign-out address/i, /\bOAuth\b/, /\bclient_/, /\b[a-z]+_[a-z_]+\b/]
  const plain = (s: string | null | undefined, why: string) => { for (const j of JARGON) expect(s ?? '', `${why}: ${j}`).not.toMatch(j) }

  test('every fixed sentence, title and piece of advice at every step, and every sign-in return, is in plain words', () => {
    for (const reason of REASONS) plain(CONNECT_REASON_TEXT[reason], reason)
    for (const at of WHERE) for (const reason of REASONS) {
      const n = noticeOf(new AgentError('invalid', 'x', { reason }), at)
      plain(n.title, `${at} ${reason} title`); plain(n.text, `${at} ${reason} text`); plain(n.advice, `${at} ${reason} advice`)
    }
    for (const [code, line] of Object.entries(RETURN_WORDS)) { const l = line('Kestreldesk'); plain(l.text, code); plain(l.advice, code) }
    // The control: the check catches the words it is there for.
    expect(() => plain('Paste the MCP token address and its scopes.', 'control')).toThrow()
    expect(CONNECT_REASON_TEXT.not_mcp).toContain('(an MCP server)')
  })
})
