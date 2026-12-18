// @vitest-environment jsdom
// What the chat draws for a tool link (an address the server stamped on a checked answer's text part). Ways it can
// fail, written first:
//  1. an address that isn't exactly a stamped one opens (the same host, a longer path, a query added, another case);
//  2. a stamped link opens without the attributes that keep the new tab from learning of the app, or without its host
//     in view, so a label can pass one site off as another;
//  3. a stamp is honoured where no check ran (unchecked words, a page, a file, an answer without the check's mark);
//  4. the host is drawn as text, so a copy of the answer (and the stored drawn text) holds words the agent never wrote.
// Every href and attribute is read back through the DOM's parser (jsdom), never by matching the markup.
import { fc, test as fcTest } from '@fast-check/vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { Look } from './policy'
import { toolLinkTarget } from './policy'
import { Markdown, type MarkdownProps } from './renderer'

vi.mock('../../../ui', () => ({ IconButton: () => null }))
vi.mock('../copy', () => ({ copyText: () => undefined }))

const ISSUE = 'https://linear.app/acme/issue/8f14e45f-ceea-467f-a0e6-6b2a4c1d9e11/late-orders'
const HOST = 'linear.app'

function drawn(text: string, props: Partial<MarkdownProps> = {}) {
  const html = renderToStaticMarkup(createElement(Markdown, { text, linksChecked: true, toolLinks: [ISSUE], ...props }))
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return {
    links: [...body.querySelectorAll('a')],
    hosts: [...body.querySelectorAll('[data-tool-link-host]')].map(h => h.getAttribute('data-tool-link-host')),
    text: body.textContent ?? '',
    body,
  }
}

describe('a stamped link', () => {
  test('opens in a new tab that learns nothing of the app, with its host after the label and outside the link (failure 2)', () => {
    const d = drawn(`Filed as [Late orders](${ISSUE}).`)
    expect(d.links).toHaveLength(1)
    const a = d.links[0]!
    expect(a.getAttribute('href')).toBe(ISSUE)
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow')
    expect(a.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(a.hasAttribute('data-tool-link')).toBe(true)
    expect(a.textContent).toBe('Late orders')
    expect(d.hosts).toEqual([HOST])
    const host = a.nextElementSibling!
    expect(host.getAttribute('data-tool-link-host')).toBe(HOST)
    expect(a.contains(host)).toBe(false)
  })

  test('the host is no text: the answer reads as the agent wrote it (failure 4)', () => {
    const d = drawn(`Filed as [Late orders](${ISSUE}).`)
    expect(d.text).toBe('Filed as Late orders.')
    expect(d.body.querySelector('[data-tool-link-host]')!.textContent).toBe('')
  })

  test.each([
    ['written bare', ISSUE],
    ['as an autolink', `<${ISSUE}>`],
    ['with its own address as the label', `[${ISSUE}](${ISSUE})`],
    ['with its host first in the label', `[linear.app/acme: late orders](${ISSUE})`],
  ])('%s shows its host once: the label already starts with it', (_name, text) => {
    const d = drawn(text)
    expect(d.links.map(a => a.getAttribute('href'))).toEqual([ISSUE])
    expect(d.hosts).toEqual([])
  })

  test('written where a picture goes is its words as the link: nothing is loaded', () => {
    const d = drawn(`![The late orders board](${ISSUE})`)
    expect(d.body.querySelector('img')).toBeNull()
    expect(d.links).toHaveLength(1)
    expect(d.links[0]!.getAttribute('href')).toBe(ISSUE)
    expect(d.links[0]!.hasAttribute('data-md-picture')).toBe(true)
    expect(d.links[0]!.getAttribute('rel')).toBe('noopener noreferrer nofollow')
    expect(d.links[0]!.textContent).toBe('The late orders board')
    expect(d.hosts).toEqual([HOST])
  })

  test.each([
    ['https://bank.example.com/login'],
    ['www.bank.example.com'],
    ['http://bank.example.com'],
  ])('under a label that reads as another site\'s address (%s) is text, its real address after it (failure 2)', label => {
    const d = drawn(`[${label}](${ISSUE})`)
    expect(d.links).toEqual([])
    expect(d.hosts).toEqual([])
    expect(d.text).toBe(`${label} (${ISSUE})`)
  })

  test.each([
    // An unlisted picture with no alt draws nothing (the sanitizer drops it), so only the real address shows.
    ['its alt', `[![https://bank.example.com/login](${ISSUE})](${ISSUE})`, `https://bank.example.com/login (${ISSUE})`],
    ['its address, with no alt', `[![](https://bank.example.com/login)](${ISSUE})`, ` (${ISSUE})`],
  ])('under a picture whose words read as another site\'s address (%s) is text, its real address after it (failure 2)', (_name, text, shown) => {
    const d = drawn(text)
    expect(d.body.querySelector('[data-tool-link]')).toBeNull()
    expect(d.hosts).toEqual([])
    expect(d.text).toBe(shown)
  })

  test('under a picture whose alt is plain words it is still the link, its host after it', () => {
    const d = drawn(`[![The late orders board](${ISSUE})](${ISSUE})`)
    expect(d.links.map(a => a.getAttribute('href'))).toEqual([ISSUE])
    expect(d.links[0]!.textContent).toBe('The late orders board')
    expect(d.hosts).toEqual([HOST])
  })
})

describe('an address that isn\'t exactly a stamped one stays text (failure 1)', () => {
  test.each([
    ['a longer path', `${ISSUE}/comments`],
    ['a query added', `${ISSUE}?next=1`],
    ['a fragment added', `${ISSUE}#comment-1`],
    ['another case', ISSUE.replace('/acme/', '/Acme/')],
    ['the host alone', `https://${HOST}/`],
    ['another host with the same path', ISSUE.replace(HOST, 'linear.app.evil.example')],
    ['plain http', ISSUE.replace('https:', 'http:')],
    ['a port', ISSUE.replace(HOST, `${HOST}:444`)],
    ['a user name', ISSUE.replace('https://', 'https://team@')],
  ])('%s', (_name, address) => {
    const d = drawn(`[Late orders](${address}) and ![board](${address})`)
    expect(d.links).toEqual([])
    expect(d.hosts).toEqual([])
  })

  test('a stamp that doesn\'t keep the link shape opens nothing, even written exactly', () => {
    for (const bad of ['http://linear.app/x', 'https://linear.app/r?to=https://evil.example.com', 'https://linear.app/oauth/authorize', 'javascript:alert(1)']) {
      expect(drawn(`[Late orders](${bad})`, { toolLinks: [bad] }).links, bad).toEqual([])
    }
  })
})

describe('a stamp counts only where the check ran (failure 3)', () => {
  test.each<[string, Partial<MarkdownProps>]>([
    ['an answer without the check\'s mark', { linksChecked: false }],
    ['words still arriving, unchecked', { unchecked: true }],
    ['a page', { look: 'page' satisfies Look }],
    ['a file', { look: 'file' satisfies Look }],
    ['no stamp', { toolLinks: [] }],
  ])('%s', (_name, props) => {
    const d = drawn(`Filed as [Late orders](${ISSUE}).`, props)
    expect(d.body.querySelector('[data-tool-link]')).toBeNull()
    expect(d.hosts).toEqual([])
  })
})

const label = fc.oneof(
  fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .:/-]{0,24}$/),
  fc.constantFrom('https://bank.example.com', 'www.bank.example.com/a', 'linear.app', 'https://linear.app/acme', 'HTTPS://LINEAR.APP', 'https://', 'www.', 'linear.app.evil.example'),
)
const change = fc.constantFrom('', '/x', '?a=1', '#f', '%20', '/', '.', 'A')

describe('toolLinkTarget', () => {
  fcTest.prop([label, change, fc.constantFrom<Look>('chat', 'page', 'file'), fc.boolean()], { numRuns: 300 })(
    'only the exact stamped address is a tool link, only in checked chat words, and its host is hidden only under a label that starts with it', (text, extra, look, unchecked) => {
      const got = toolLinkTarget(`${ISSUE}${extra}`, look, [ISSUE], text, unchecked)
      if (extra !== '' || look !== 'chat' || unchecked) {
        expect(got).toBeNull()
        return
      }
      if (got === null) {
        // Refused for its label alone: one that reads as an address somewhere else.
        expect(text.trim()).toMatch(/^(?:https?:\/\/|www\.)/i)
        expect(text.trim().toLowerCase()).not.toMatch(/^https?:\/\/linear\.app(?:[/?#]|$)/)
        return
      }
      expect(got.href).toBe(ISSUE)
      expect(got.host).toBe(HOST)
      const read = text.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
      expect(got.showHost).toBe(read !== HOST && !read.startsWith(`${HOST}/`))
    })
})
