// The one rule for a tool link's shape and host (tool-links.ts), case by case. Ways it could go wrong, written first:
//  1. a look-alike host passes (a longer name that starts like the real one, a name after an `@`, a trailing dot, a
//     letter swapped, punycode), so a link to someone else's site is drawn as the tool's own;
//  2. a wildcard entry takes the bare name or a deeper name, so `*.vendor.com` covers the vendor's sign-in or API host;
//  3. an address that isn't spelled as the URL parser writes it passes, so two sides disagree on "the same link";
//  4. a redirect or a sign-in consent page on the tool's own host passes: the link opens there and lands elsewhere;
//  5. a deep link or a signed asset link loses its fragment or query, so the link the tool gave no longer works.
import { describe, expect, it } from 'vitest'
import { isLinkHost, isLinkHostEntry, TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX, toolLinkKey, toolLinkKeys, toolLinkShape } from './protocol/tool-links.ts'

const HOSTS = ['linear.app', '*.gorgias.com']
const key = (raw: string) => toolLinkKey(raw, HOSTS)

describe('toolLinkKey: what qualifies is kept exactly as given (failure 5)', () => {
  it.each([
    ['a page', 'https://linear.app/acme/issue/ENG-12/title'],
    ['a signed query', 'https://linear.app/f/a.png?X-Amz-Signature=ab12&X-Amz-Expires=3600'],
    ['a fragment', 'https://linear.app/acme/issue/ENG-12#comment-9f'],
    ['a tenant under a wildcard entry', 'https://brand.gorgias.com/app/ticket/1'],
    ['percent-encoded text in the path', 'https://linear.app/acme/view/My%20issues'],
    ['a query value with a colon or a path of its own', 'https://linear.app/acme/issues?q=status:open&from=/acme/inbox'],
    ['a word that only holds a sign-in name', 'https://linear.app/acme/issue/ENG-12/fix-login-page'],
    ['a query value with controls and spaces around a path', 'https://linear.app/acme/issues?q=%01is:open+label:bug%20&from=%20/acme%0A/inbox'],
  ])('%s', (_name, raw) => {
    expect(key(raw)).toBe(raw)
  })

  it('a bare origin is its address with the slash the URL parser adds', () => {
    expect(key('https://linear.app')).toBe('https://linear.app/')
    expect(key('https://linear.app/')).toBe('https://linear.app/')
  })
})

describe('toolLinkKey: what never qualifies', () => {
  it.each([
    ['the bare name under a wildcard (failure 2)', 'https://gorgias.com/x'],
    ['two labels under a wildcard (failure 2)', 'https://a.b.gorgias.com/x'],
    ['a longer host that starts like the real one (failure 1)', 'https://linear.app.evil.com/x'],
    ['a swapped letter (failure 1)', 'https://1inear.app/x'],
    ['the real name as a user name (failure 1)', 'https://linear.app@evil.com/x'],
    ['a trailing dot (failure 1)', 'https://linear.app./x'],
    ['punycode (failure 1)', 'https://xn--linar-cva.app/x'],
    ['a Unicode host (failure 1)', 'https://linéar.app/x'],
    ['http', 'http://linear.app/x'],
    ['a script', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,x'],
    ['a port', 'https://linear.app:8443/x'],
    ['the default port written out (failure 3)', 'https://linear.app:443/x'],
    ['a capital in the host (failure 3)', 'https://Linear.app/x'],
    ['a capital in the scheme (failure 3)', 'HTTPS://linear.app/x'],
    ['a dot segment (failure 3)', 'https://linear.app/a/../b'],
    ['a space', 'https://linear.app/a b'],
    ['an address in a query value (failure 4)', 'https://linear.app/r?to=https://evil.com'],
    ['an address in a query value, encoded once (failure 4)', 'https://linear.app/r?to=https%3A%2F%2Fevil.com'],
    ['an address in a query value, encoded twice (failure 4)', 'https://linear.app/r?to=https%253A%252F%252Fevil.com'],
    ['a scheme-relative query value (failure 4)', 'https://linear.app/r?next=//evil.com'],
    ['a scheme-relative query value, encoded (failure 4)', 'https://linear.app/r?next=%2F%2Fevil.com'],
    ['a backslash query value (failure 4)', 'https://linear.app/r?next=/%5Cevil.com'],
    ['two backslashes, encoded (failure 4)', 'https://linear.app/r?next=%5C%5Cevil.com'],
    ['a backslash then a slash, encoded (failure 4)', 'https://linear.app/r?next=%5C/evil.com'],
    ['a scheme with backslashes (failure 4)', 'https://linear.app/r?to=https%3A%5C%5Cevil.com'],
    ['a scheme with a slash and a backslash (failure 4)', 'https://linear.app/r?to=https:/%5Cevil.com'],
    ['a scheme with no slashes (failure 4)', 'https://linear.app/r?next=https:evil.com'],
    ['a scheme with one slash (failure 4)', 'https://linear.app/r?next=https:/evil.com'],
    ['a tab before the slashes (failure 4)', 'https://linear.app/r?next=%09//evil.com'],
    ['a tab between the slashes (failure 4)', 'https://linear.app/r?next=/%09/evil.com'],
    ['a space before the slashes (failure 4)', 'https://linear.app/r?next=%20//evil.com'],
    ['a control character before the slashes (failure 4)', 'https://linear.app/r?next=%01//evil.example/x'],
    ['a control character before a scheme (failure 4)', 'https://linear.app/r?next=%01https:evil.example'],
    ['a null before the slashes (failure 4)', 'https://linear.app/r?next=%00//evil.example'],
    ['a control character before the slashes, encoded twice (failure 4)', 'https://linear.app/r?next=%251F//evil.example'],
    ['controls and spaces before a scheme, tabs inside it (failure 4)', 'https://linear.app/r?next=%1F%20%0Bh%09ttps:evil.example'],
    ['a plus before the slashes, encoded once, a form decoder reads as a space (failure 4)', 'https://linear.app/r?next=%252B//evil.example'],
    ['an address in the path (failure 4)', 'https://linear.app/go/https://evil.com'],
    ['an address in the fragment (failure 4)', 'https://linear.app/go#https://evil.com'],
    ['a consent page (failure 4)', 'https://linear.app/oauth/authorize?scope=read'],
    ['a consent page, any case (failure 4)', 'https://linear.app/OAuth2/x'],
    ['a consent page, encoded (failure 4)', 'https://linear.app/%6Fauth/x'],
    ['a consent page, its slashes encoded (failure 4)', 'https://linear.app/a%2Foauth%2Fauthorize'],
    ['a consent page by name (failure 4)', 'https://linear.app/consent'],
    ['a sign-in page (failure 4)', 'https://linear.app/saml/login'],
    ['a consent query (failure 4)', 'https://linear.app/x?client_id=abc'],
    ['a redirect query name (failure 4)', 'https://linear.app/x?Redirect_URI=abc'],
    ['an empty string', ''],
    ['no address at all', 'see the issue'],
  ])('%s', (_name, raw) => {
    expect(key(raw)).toBeNull()
  })

  it('an address past the length cap, and one at it', () => {
    const at = `https://linear.app/${'a'.repeat(TOOL_LINK_MAX_CHARS - 'https://linear.app/'.length)}`
    expect(at).toHaveLength(TOOL_LINK_MAX_CHARS)
    expect(key(at)).toBe(at)
    expect(key(`${at}a`)).toBeNull()
  })

  it('no host list, or another connection\'s, gives no key for a link of the right shape', () => {
    expect(toolLinkShape('https://linear.app/acme/issue/ENG-12')).toBe('https://linear.app/acme/issue/ENG-12')
    expect(toolLinkKey('https://linear.app/acme/issue/ENG-12', [])).toBeNull()
    expect(toolLinkKey('https://linear.app/acme/issue/ENG-12', ['app.notion.com'])).toBeNull()
  })
})

describe('link host entries', () => {
  it('an entry is an exact public host name, or `*.` and one', () => {
    for (const ok of ['linear.app', 'www.klaviyo.com', '*.gorgias.com', '*.admin.mailchimp.com']) expect(isLinkHostEntry(ok), ok).toBe(true)
    for (const bad of ['Linear.app', 'linear.app/', 'https://linear.app', '*', '*.', '*.*.gorgias.com', 'a.*.com', 'localhost', '10.0.0.1', 'linear.app:443', 'xn--linar-cva.app', '']) {
      expect(isLinkHostEntry(bad), bad).toBe(false)
    }
  })

  it('a wildcard stands for exactly one more label (failure 2)', () => {
    expect(isLinkHost('brand.gorgias.com', ['*.gorgias.com'])).toBe(true)
    expect(isLinkHost('gorgias.com', ['*.gorgias.com'])).toBe(false)
    expect(isLinkHost('a.b.gorgias.com', ['*.gorgias.com'])).toBe(false)
    expect(isLinkHost('evilgorgias.com', ['*.gorgias.com'])).toBe(false)
    expect(isLinkHost('us19.admin.mailchimp.com', ['*.admin.mailchimp.com'])).toBe(true)
    expect(isLinkHost('admin.mailchimp.com', ['*.admin.mailchimp.com'])).toBe(false)
  })
})

describe('toolLinkKeys: the first distinct keys of an answer', () => {
  it('keeps order, drops repeats and what does not qualify, and stops at the cap', () => {
    const many = Array.from({ length: TOOL_LINKS_MAX + 6 }, (_, i) => `https://linear.app/acme/issue/ENG-${i}`)
    expect(toolLinkKeys(['https://evil.com/x', many[1]!, many[0]!, many[1]!, 'http://linear.app/x'], HOSTS)).toEqual([many[1], many[0]])
    const kept = toolLinkKeys(many, HOSTS)
    expect(kept).toHaveLength(TOOL_LINKS_MAX)
    expect(kept).toEqual(many.slice(0, TOOL_LINKS_MAX))
    expect(toolLinkKeys(many, [])).toEqual([])
  })
})
