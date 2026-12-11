// The shared count badge and the dropdown's empty value, rendered to markup. Ways they could break:
//  - the badge draws at zero, or shows 10+ as a bare number where a cap was asked for (the bell caps at "9+");
//  - a dropdown with an empty value draws a blank button (Radix shows the placeholder, never the children, then).
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, test, vi } from 'vitest'

vi.hoisted(() => {
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined, clear: () => undefined, key: () => null, length: 0 }
  const g = globalThis as Record<string, unknown>
  g.window = Object.assign(globalThis, { addEventListener: () => undefined, removeEventListener: () => undefined, matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }), localStorage: storage, sessionStorage: storage })
})

let CountBadge: typeof import('./chrome').CountBadge
let Select: typeof import('./select-field').Select
beforeAll(async () => {
  ;({ CountBadge } = await import('./chrome'))
  ;({ Select } = await import('./select-field'))
})

const badge = (count: number, max?: number) => renderToStaticMarkup(createElement(CountBadge, { count, max }))
/** The markup's text: what sits between its tags (read out, never cleaned, so no tag can survive into it). */
const text = (h: string) => [...`>${h}<`.matchAll(/>([^<]*)</g)].map(m => m[1]).join('')

describe('CountBadge', () => {
  test.each([[0, 9, ''], [-1, 9, ''], [1, 9, '1'], [9, 9, '9'], [10, 9, '9+'], [120, 9, '9+'], [12, undefined, '12']])('%i with cap %s reads "%s"', (n, max, shown) => {
    const h = badge(n, max)
    expect(text(h)).toBe(shown)
    expect(h === '').toBe(shown === '')
    if (h) expect(h).toContain('aria-hidden="true"')
  })
})

describe('Select with an empty value', () => {
  const html = (p: Partial<Parameters<typeof Select>[0]>) => renderToStaticMarkup(createElement(Select, { label: 'Add a channel', value: '', options: ['#sales'], onChange: () => undefined, ...p }))
  test('shows the default placeholder, muted', () => {
    const h = html({})
    expect(text(h)).toContain('Choose one')
    expect(h).toContain('data-placeholder')
  })
  test("shows the row's own words when it has them", () => expect(text(html({ display: 'Choose a channel' }))).toContain('Choose a channel'))
  test('a picked value shows as it is', () => {
    const h = html({ value: '#sales' })
    expect(text(h)).toContain('#sales')
    expect(h).not.toContain('data-placeholder')
  })
})
