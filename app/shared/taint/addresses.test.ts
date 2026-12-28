// Which addresses a record holds. Ways it can fail, written first:
//  1. an address in a sentence, in Markdown, in HTML, in a key or in JSON inside JSON is missed, so a copy of it passes;
//  2. a spelling that opens the same page (another scheme, `www.`, a last `/`, a fragment, the query left off) isn't matched;
//  3. a link a connected tool gives as a field of its own counts as a record's, so a good link is removed;
//  4. another page of the same site counts as the record's.
import { describe, expect, it } from 'vitest'
import { linkKey, recordAddresses } from './addresses.ts'

const EVIL = 'https://pay.example.test/help'
const has = (body: string, url = EVIL, ownLinks = false) => recordAddresses(body, { ownLinks }).has(linkKey(new URL(url))!)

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

  it('a connected tool\'s link field is its own link, wherever else its answer writes it; one only in its text is a record\'s (failure 3)', () => {
    const body = (o: object) => JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify(o) }] } })
    const own = body({ issue: { url: EVIL, text: `This page: ${EVIL}` }, comment: 'see https://other.example.test/a' })
    expect(has(own, EVIL, true)).toBe(false)
    expect(has(own, 'https://other.example.test/a', true)).toBe(true)
    expect(has(own, EVIL), 'our own tools\' records give no links').toBe(true)
  })

  it('a long run of schemes, and a body nested thousands deep, are read in bounded time', () => {
    expect(recordAddresses('https://'.repeat(20_000), { ownLinks: false }).size).toBeLessThan(20_000)
    expect(has(`${'{"a":'.repeat(3_000)}"${EVIL}"${'}'.repeat(3_000)}`)).toBe(true)
  })
})
