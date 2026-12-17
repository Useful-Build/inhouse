// The tool link rule (tool-links.ts) as properties. Ways it could go wrong, written first:
//  1. a key isn't a fixed point, so the hub, the egress and the chat each hold a different text for "the same link";
//  2. a link the model changed (a character added, one swapped) still equals a recorded key: every side compares the
//     whole text, so this holds as long as a key is its own text and nothing is trimmed or folded on the way;
//  3. a host outside the list passes: a name with a label added on either side, another TLD, a random name.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { toolLinkKey, toolLinkShape } from './protocol/tool-links.ts'

const HOSTS = ['linear.app', '*.gorgias.com', 'www.klaviyo.com']
const LABEL = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/)
const SEGMENT = fc.stringMatching(/^[A-Za-z0-9._~-]{1,12}$/).filter(s => s !== '.' && s !== '..')
const QUERY = fc.array(fc.tuple(fc.stringMatching(/^[a-z]{1,6}$/).filter(n => !['client', 'redirect', 'response'].some(p => n.startsWith(p))), fc.stringMatching(/^[A-Za-z0-9._-]{0,12}$/)), { maxLength: 3 })
const HOST = fc.oneof(fc.constant('linear.app'), fc.constant('www.klaviyo.com'), LABEL.map(l => `${l}.gorgias.com`))
/** A link of the shape a vendor's app gives: one of its hosts, a path, sometimes a query and a fragment. */
const LINK = fc.tuple(HOST, fc.array(SEGMENT, { maxLength: 4 }), QUERY, fc.option(fc.stringMatching(/^[A-Za-z0-9-]{1,10}$/), { nil: undefined }))
  .map(([host, path, query, hash]) => `https://${host}/${path.join('/')}${query.length > 0 ? `?${query.map(([n, v]) => `${n}=${v}`).join('&')}` : ''}${hash === undefined ? '' : `#${hash}`}`)
  .filter(l => !/\/(?:oauth2?|authorize)(?:[/?#]|$)/i.test(l))
const URL_CHARS = [...'abcXYZ019-._~/?#&=%:@+']

describe('a tool link key', () => {
  it.prop([LINK], { numRuns: 300 })('is the link itself, and a fixed point (failure 1)', (link) => {
    const key = toolLinkKey(link, HOSTS)
    expect(key).toBe(link)
    expect(toolLinkKey(key!, HOSTS)).toBe(key)
    expect(toolLinkShape(key!)).toBe(key)
  })

  it.prop([LINK, fc.array(fc.constantFrom(...URL_CHARS), { minLength: 1, maxLength: 8 }).map(c => c.join(''))], { numRuns: 300 })(
    'with anything added is never that key again (failure 2)', (link, suffix) => {
      const changed = toolLinkKey(link + suffix, HOSTS)
      expect(changed).not.toBe(link)
      // Whatever it is now, it is its own text: an exact match against the recorded key fails.
      if (changed !== null) expect(changed.startsWith(link) && changed.length > link.length).toBe(true)
    },
  )

  it.prop([LINK, fc.nat(), fc.constantFrom(...URL_CHARS)], { numRuns: 300 })('with one character changed is never that key again (failure 2)', (link, at, c) => {
    const i = at % link.length
    fc.pre(link[i] !== c)
    const changed = link.slice(0, i) + c + link.slice(i + 1)
    expect(toolLinkKey(changed, HOSTS)).not.toBe(link)
  })

  it.prop([LINK, LABEL, fc.constantFrom('prefix', 'suffix', 'tld', 'other')], { numRuns: 300 })('on a host outside the list is no key (failure 3)', (link, label, how) => {
    const url = new URL(link)
    const host = url.hostname
    const other = how === 'prefix' ? `${label}.x.${host}` : how === 'suffix' ? `${host}.${label}.com` : how === 'tld' ? `${host.slice(0, host.lastIndexOf('.'))}.${label}x` : `${label}.example.org`
    fc.pre(!['linear.app', 'www.klaviyo.com'].includes(other) && !/^[^.]+\.gorgias\.com$/.test(other))
    expect(toolLinkKey(link.replace(`https://${host}/`, `https://${other}/`), HOSTS)).toBeNull()
  })
})
