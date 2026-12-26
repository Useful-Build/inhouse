// The client stylesheet takes its utility classes from src/ only. Tailwind's automatic scan reads every file under the
// app, so a bracketed marker in server code or a test (the secret scrubber's own marker, for one) becomes a CSS rule or
// fails the client build. Compiles the stylesheet the way @tailwindcss/vite does, without a build.
// @ts-expect-error node types are not in the app tsconfig; this test only reads the stylesheet beside it.
import { readFileSync } from 'node:fs'
import { compile } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'
import { describe, expect, test } from 'vitest'

const SRC = decodeURIComponent(new URL('./', import.meta.url).pathname).replace(/\/$/, '')
const APP = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/\/$/, '')
const CSS = `${SRC}/index.css`

async function compileStylesheet(): Promise<{ css: string; files: string[] }> {
  const compiler = await compile(readFileSync(CSS, 'utf8'), {
    base: SRC,
    onDependency: () => {},
  })
  const sources = (
    compiler.root === 'none'
      ? []
      : compiler.root === null
        ? [{ base: APP, pattern: '**/*', negated: false }]
        : [{ ...compiler.root, negated: false }]
  ).concat(compiler.sources)
  const scanner = new Scanner({ sources })
  const candidates = scanner.scan()
  return { css: compiler.build(candidates), files: scanner.files }
}

describe('index.css source detection', () => {
  test('scans only src, so a marker in server or test files makes no rule', async () => {
    const { css, files } = await compileStylesheet()
    expect(css.match(/[{;]\s*secret\s*:/)).toBeNull()
    expect(css.includes('.bg-card')).toBe(true)
    expect(files.length).toBeGreaterThan(0)
    expect(files.filter(file => !file.startsWith(`${SRC}/`)).length).toBe(0)
  })
})
