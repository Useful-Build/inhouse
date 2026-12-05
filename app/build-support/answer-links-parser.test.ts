// The answer link check reads an answer with the chat renderer's own Markdown parser (Stage 2 S-26, round 4 of PR #921):
// shared/answer-links.ts imports the packages Streamdown's remark step runs. Way it can fail, written first: an upgrade
// leaves two copies of a parser package in the tree (the check on one version, the renderer on another), so they read
// the same text differently again. The lockfile says what is installed: each package is there once, at the version
// package.json pins. A Streamdown or remark upgrade that wants another version fails here until the pin moves with it.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')) as Record<string, unknown>
const lock = read('package-lock.json') as { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> }
const manifest = read('package.json') as { dependencies: Record<string, string> }

/** Every place the lockfile installs `name`. */
const copies = (name: string) => Object.keys(lock.packages).filter(path => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))

describe('the answer link check and the renderer run one parser', () => {
  // What the check imports, and what does the parsing under them (micromark, GFM's autolink pass and its find-and-replace).
  const IMPORTED = ['mdast-util-from-markdown', 'mdast-util-gfm', 'micromark-extension-gfm', 'decode-named-character-reference']
  const UNDER = ['micromark', 'micromark-extension-gfm-autolink-literal', 'mdast-util-gfm-autolink-literal', 'mdast-util-find-and-replace', 'micromark-core-commonmark']

  it.each([...IMPORTED, ...UNDER])('%s is installed once', name => {
    expect(copies(name)).toEqual([`node_modules/${name}`])
  })

  it.each(IMPORTED)('%s is pinned in package.json to the version installed', name => {
    expect(manifest.dependencies[name]).toBe(lock.packages[`node_modules/${name}`]!.version)
  })

  it('they are the packages the renderer parses with: Streamdown runs remark-parse and remark-gfm, which run these', () => {
    const needs = (name: string) => Object.keys(lock.packages[`node_modules/${name}`]?.dependencies ?? {})
    expect(needs('streamdown')).toEqual(expect.arrayContaining(['remark-parse', 'remark-gfm']))
    expect(needs('remark-parse')).toContain('mdast-util-from-markdown')
    expect(needs('remark-gfm')).toEqual(expect.arrayContaining(['mdast-util-gfm', 'micromark-extension-gfm']))
    expect(copies('remark-parse')).toHaveLength(1)
    expect(copies('remark-gfm')).toHaveLength(1)
  })
})
