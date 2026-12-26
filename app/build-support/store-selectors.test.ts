// U-14: no screen subscribes to the whole store. `useUi()` with no selector renders its component again on every change
// anywhere (each character typed in the composer, each toast, each frame of another chat's run): in Chats.tsx that was
// the whole conversation on every keystroke. A component reads the fields it shows with selectors, and its actions with
// `useUi.getState()`. Scanned over the shipped app code.
import { expect, it } from 'vitest'
import { readApp, sourceFiles } from './source-scan.ts'

// No selector, or one that hands back the whole store (`useUi(s => s)`).
const WHOLE = /\buseUi\(\s*(?:\)|\(?\s*(\w+)\s*\)?\s*=>\s*\1\s*\))/
const WHOLE_PROBE: [string, boolean][] = [['useUi()', true], ['useUi(s => s)', true], ['useUi((s) => s)', true], ['useUi(s => s.phone)', false], ['useUi(openRun)', false]]

it('no component reads the whole store (useUi() with no selector, or useUi(s => s))', () => {
  expect(WHOLE_PROBE.every(([t, hit]) => WHOLE.test(t) === hit)).toBe(true)
  const hits = sourceFiles('src').filter(f => WHOLE.test(readApp(f)))
  expect(hits).toEqual([])
})
