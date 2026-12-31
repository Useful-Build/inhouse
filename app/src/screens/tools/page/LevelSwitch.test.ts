// @vitest-environment jsdom
// A level that can't be picked. Way it can fail: its icon is faded until it reads as missing, so nobody finds the reason
// in its tooltip.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet.
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LevelSwitch } from './LevelSwitch'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const css = readFileSync('src/index.css', 'utf8') as string
/** A token's two values in index.css: light, then dark. */
const values = (token: string) => [...css.matchAll(new RegExp(`^  ${token}: (#[0-9a-f]{6});`, 'gm'))].map(m => m[1]!)
const luminance = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0)
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05) }

test('a held-back level keeps a solid colour, at least 3:1 on the track in both themes', () => {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(TooltipProvider, null, createElement(LevelSwitch, { value: 'approve', label: 'Permission', busy: false, onPick: () => {}, notes: { allow: { tip: 'It moves money', off: true } } }))))
  const held = host.querySelector('[aria-disabled="true"]')!
  expect([...held.classList].filter(c => c.startsWith('opacity-'))).toEqual([])
  expect(held.classList).toContain('text-level-held')
  expect(held.classList).not.toContain('text-muted-foreground')
  // The Plugins pages set their own `--fill` (`plugin-page` in index.css).
  const [icon, track] = [values('--app-level-held'), values('--app-plugin-fill')]
  expect([icon.length, track.length]).toEqual([2, 2])
  icon.forEach((c, i) => expect(contrast(c, track[i]!), `${c} on ${track[i]}`).toBeGreaterThanOrEqual(3))
  act(() => root.unmount()); host.remove()
})
