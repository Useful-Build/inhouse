// The P3 technical keys (p3-design 4.9): `t:webfetch`'s host list and `t:max_turns`. Expected values are literals here
// or the runner protocol's own `Hostname` rule. Ways it can fail, written down first:
//  1. a host list the runner would refuse saves (every turn then fails to start), or a good one is refused (a local name
//     like `erp.local` or a `--` label like punycode included: the runner's `fetchHostRefusal`);
//  2. an IP literal, a trailing dot, 51 hosts or 4,001 characters saves;
//  3. an empty value is refused (6.2: empty is the default, any public host);
//  4. the table (the mock's check) and the zod registry (the server's) disagree on a list.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { RunStartFields } from '../protocol/index.ts'
import { LOCAL_NAMES, LOCAL_SUFFIXES, hasReservedLabel, isLocalHostName } from '../protocol/webfetch-hosts.ts'
import { LOCAL_HOST_NAMES, LOCAL_HOST_SUFFIXES, hostNeverReachable, meetsRule, parseHostlist, settingRow } from './settings-table.ts'
import { settingSpec } from './settings.ts'

const saves = (v: unknown) => settingSpec('t:webfetch')!.value.safeParse(v).success
const protocolHost = RunStartFields.shape.webFetchDomains.unwrap().element

describe('t:webfetch (failures 1-3)', () => {
  it('saves these lists', () => {
    for (const v of ['', 'example.com', 'example.com\ndocs.example.org', 'a-b.example.co.uk', 'x1.io']) expect(saves(v), JSON.stringify(v)).toBe(true)
  })
  it('refuses these', () => {
    for (const v of [
      'example.com.', 'Example.com', 'localhost', '10.0.0.1', '192.168.1.1', '[::1]', '::1', 'example.com:443', 'https://example.com',
      'example.com\n', '\nexample.com', 'a.com\n\nb.com', ' example.com', 'example.com ', 'exa_mple.com', '-a.com', 'a-.com',
      'example.com\r\ndocs.example.com', true, null,
    ]) expect(saves(v), JSON.stringify(v)).toBe(false)
  })
  // The runner refuses these at setup and every chat turn then fails, so an Admin can't save them (A2: the list is an Admin's).
  it('refuses local names and reserved labels the runner would refuse', () => {
    for (const v of ['erp.local', 'shop.internal', 'a.b.localhost', 'x.localdomain', 'nas.home.arpa', 'a.lan', 'a.intranet', 'a.private', 'a.corp', 'a.home', 'api.svc', 'db.cluster.local', 'xn--bcher-kva.example', 'a.xn--p1ai', 'ab--cd.example.com', 'docs.example.com\nerp.local']) {
      expect(saves(v), v).toBe(false)
      expect(meetsRule(settingRow('t:webfetch')!.rule, v), v).toBe(false)
      expect(parseHostlist(v), v).toBeNull()
    }
    // Close lookalikes that are public names stay savable.
    for (const v of ['localhost.example.com', 'local.example.com', 'internal.example.com', 'a-b--c.example.com', 'a.b-c.example.org', 'homeinternal.example']) expect(saves(v), v).toBe(true)
  })
  it('the table\'s copy of the runner\'s lists is the runner\'s (shared/protocol/webfetch-hosts.ts)', () => {
    expect(LOCAL_HOST_NAMES).toEqual(LOCAL_NAMES)
    expect(LOCAL_HOST_SUFFIXES).toEqual(LOCAL_SUFFIXES)
  })
  test.prop([fc.oneof(fc.domain(), fc.constantFrom('erp.local', 'a.xn--p1ai', 'ab--cd.example.com', 'x.svc', 'localhost', 'example.com'))])('the table\'s reason exists exactly when the runner\'s rule refuses the name', h => {
    expect(hostNeverReachable(h) !== null, h).toBe(isLocalHostName(h) || hasReservedLabel(h))
  })
  it('every suffix the runner refuses is refused at save, whatever comes before it', () => {
    for (const s of LOCAL_SUFFIXES) expect(saves(`a${s}`), s).toBe(false)
  })
  it('takes 50 hosts and refuses 51', () => {
    const hosts = (n: number) => Array.from({ length: n }, (_, i) => `h${i}.example.com`).join('\n')
    expect(saves(hosts(50))).toBe(true)
    expect(saves(hosts(51))).toBe(false)
  })
  it('takes 4,000 characters and refuses 4,001', () => {
    // Hosts of 249 characters (three 63-character labels and one of 57); sixteen joined by newlines make 3,999.
    const host = (last: number) => ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(last)].join('.')
    expect(host(57)).toHaveLength(249)
    const list = (longer: number) => Array.from({ length: 16 }, (_, i) => host(i < longer ? 58 : 57)).join('\n')
    expect(list(0)).toHaveLength(3999)
    expect(list(1)).toHaveLength(4000)
    expect(saves(list(1))).toBe(true)
    expect(saves(list(2))).toBe(false)
  })
  it('refuses names a URL parser reads as an IP address, literally listed', () => {
    const cases: [string, boolean][] = [
      ['10.0.0.1', false], ['1.2.3.4', false], ['0x7f.0x1', false], ['1.0x7f', false], ['a.0x', false], ['a.0XFF', false],
      ['a.123', false], ['a.b.example', true], ['0x7f.example', true], ['123.example', true], ['a.x0', true], ['a.0xg', true],
    ]
    for (const [v, ok] of cases) expect(saves(v), v).toBe(ok)
  })
  // Real domain names (an alphabetic top label): the list saves exactly when the protocol takes each host.
  test.prop([fc.array(fc.domain(), { minLength: 1, maxLength: 6 })])('a list of domains saves exactly when the protocol takes each one and the runner guard would', hosts => {
    const v = hosts.join('\n')
    // The wire schema takes any name of the pattern; the save also refuses what the runner's guard refuses (local names, `--` labels).
    const expected = hosts.every(h => protocolHost.safeParse(h).success && hostNeverReachable(h) === null)
    expect(saves(v), JSON.stringify(v)).toBe(expected)
    expect(meetsRule(settingRow('t:webfetch')!.rule, v), JSON.stringify(v)).toBe(expected)
  })
  it('is redacted in the log (free text)', () => expect(settingSpec('t:webfetch')!.auditSafe).toBe(false))
})

describe('t:max_turns', () => {
  it('takes 10, 25, 50 and 100 only, logged as it is', () => {
    const spec = settingSpec('t:max_turns')!
    for (const v of ['10', '25', '50', '100']) expect(spec.value.safeParse(v).success, v).toBe(true)
    for (const v of ['5', '200', 25, '']) expect(spec.value.safeParse(v).success, String(v)).toBe(false)
    expect([spec.scope, spec.auditSafe]).toEqual(['technical', true])
  })
})
