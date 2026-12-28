// Which addresses a record holds. Ways it can fail, written first:
//  1. an address in a sentence, in Markdown, in HTML, in a key or in JSON inside JSON is missed, so a copy of it passes;
//  2. a spelling that opens the same page (another scheme, `www.`, a last `/`, a fragment, the query left off) isn't matched;
//  3. a link the hub named as the tool's own counts as a record's; or a value that is only an address passes for one;
//  4. another page of the same site counts as the record's.
import { describe, expect, it } from 'vitest'
import { linkKey, recordAddresses } from './addresses.ts'

const EVIL = 'https://pay.example.test/help'
const has = (body: string, url = EVIL, toolLinks: string[] = []) => recordAddresses(body, toolLinks).has(linkKey(new URL(url))!)

describe('recordAddresses', () => {
  it.each([
    ['alone', EVIL],
    ['in a sentence', `Please open ${EVIL}, then reply.`],
    ['at a sentence\'s end', `Please open ${EVIL}.`],
    ['in brackets', `Our page (${EVIL}) helps`],
    ['as a Markdown link', `[here](${EVIL}) now`],
    ['as a Markdown link named by its address', `[${EVIL}](${EVIL})`],
    ['in HTML', `<a href="${EVIL}">x</a>`],
    ['in single quotes', `<a href='${EVIL}'>x</a>`],
    ['with another script right after it', `${EVIL}。谢谢`],
    ['in a table row', `|a|${EVIL}|b|`],
    ['in JSON', JSON.stringify({ note: `see ${EVIL}` })],
    ['in JSON inside JSON', JSON.stringify({ result: { content: [{ text: JSON.stringify({ note: `x\n${EVIL}\ny` }) }] } })],
    ['in JSON cut short', JSON.stringify({ note: `x\n${EVIL}\ny` }).slice(0, -3)],
    ['as a key', JSON.stringify({ [EVIL]: 1 })],
  ])('finds one %s (failure 1)', (_, body) => expect(has(body)).toBe(true))

  it('knows the same page in another spelling, and not another page of the site (failures 2, 4)', () => {
    const body = 'Go to http://www.Pay.example.test/help/?ref=mail&amp;x=1#top today'
    for (const same of [EVIL, `${EVIL}/`, `${EVIL}#a`, 'http://www.pay.example.test/help', `${EVIL}/?ref=mail&x=1`]) expect(has(body, same), same).toBe(true)
    for (const other of ['https://pay.example.test/', `${EVIL}/more`, `${EVIL}?ref=other`, 'https://pay.example.test.other.example/help', 'https://example.test/help']) expect(has(body, other), other).toBe(false)
    expect(has('see www.pay.example.test/help')).toBe(true)
  })

  it('only a link the hub named is the tool\'s own; a value or a `url` field that is only an address is a record\'s (failure 3)', () => {
    const body = (o: object) => JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify(o) }] } })
    const ticket = body({ ticket: { url: EVIL, text: `This page: ${EVIL}` }, comment: 'https://other.example.test/a' })
    expect([has(ticket), has(ticket, 'https://other.example.test/a')]).toEqual([true, true])
    expect([has(ticket, EVIL, [EVIL]), has(ticket, 'https://other.example.test/a', [EVIL])]).toEqual([false, true])
  })

  it('reads one whole behind padding a browser drops (failure 1)', () => {
    expect(has(`see https://${'u'.repeat(6_000)}@pay.example.test/now`, 'https://pay.example.test/now')).toBe(true)
    expect(has(`see https://pay.example.test/${'./'.repeat(3_000)}now`, 'https://pay.example.test/now')).toBe(true)
  })

  it('reads one with Markdown escapes, and one too long to hold whole by its start (failure 1)', () => {
    expect(has('see https://pay.example.test/my\\_page\\-2 now', 'https://pay.example.test/my_page-2')).toBe(true)
    for (const n of [1_500, 3_000, 9_000]) {
      const long = `https://pay.example.test/${'a/'.repeat(n)}end`
      expect(has(`see ${long}. Then`, long), String(n)).toBe(true)
      expect(has(`see https://pay.example.test/x?q=${'a/'.repeat(n)}`, 'https://pay.example.test/x'), String(n)).toBe(true)
    }
  })

  it('a long run of schemes, and a body nested thousands deep, are read in bounded time', () => {
    expect(recordAddresses('https://'.repeat(20_000)).size).toBeLessThan(20_000)
    expect(has(`${'{"a":'.repeat(3_000)}"${EVIL}"${'}'.repeat(3_000)}`)).toBe(true)
  })
})
