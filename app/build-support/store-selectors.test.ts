// U-14: no screen subscribes to the whole store. `useUi()` with no selector renders its component again on every change
// anywhere (each character typed in the composer, each toast, each frame of another chat's run): in Chats.tsx that was
// the whole conversation on every keystroke. A component reads the fields it shows with selectors, and its actions with
// `useUi.getState()`. Scanned over the shipped app code.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [p] : []
  })
}

it('no component reads the whole store (useUi() with no selector)', () => {
  const hits = files(join(APP, 'src')).filter(f => /\buseUi\(\s*\)/.test(readFileSync(f, 'utf8'))).map(f => relative(APP, f))
  expect(hits).toEqual([])
})
