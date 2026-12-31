// @vitest-environment jsdom
// The spend bar with no limit set. Way it can fail: it names a limit of $0, or an alert at a share of nothing.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { SpendBar } from './SpendBar'
import type { SpendInfo } from './SpendBar'

const info: SpendInfo = { month: 'November', spent: '$3.00', cap: '$250', alert: '$200', alertAt: 80, pace: '', meter: { fill: 0, reached: false } }
const html = (over: Partial<SpendInfo>) => renderToStaticMarkup(createElement(SpendBar, { info: { ...info, ...over } }))

test('a limit reads as its amount with its alert; none says no limit is set, to a screen reader too', () => {
  expect(html({})).toContain('$250 limit')
  expect(html({})).toContain('Alert at $200')
  const unset = html({ cap: null, alert: '$0' })
  expect(unset).toContain('No limit set')
  expect(unset).toContain('aria-valuetext="$3.00 spent, no monthly limit set"')
  expect(unset).not.toMatch(/Alert at|null|\$0/)
})
