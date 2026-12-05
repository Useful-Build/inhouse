// No persona name and no morning email, as a text scan (codebase health round, CH-35). e2e/no-persona.spec.ts walks every
// Demo scenario, route and overlay in a browser and reads the page's text. This scan reads everything the app can say:
// every shipped source file, the demo's sample data, the prompt and the static pages, outside tests. A string a screen
// shows has to be written down in one of those files, so a persona word that reaches a screen is in the scan's reach,
// in milliseconds and without a browser. What it can't see is saved browser storage from an old version: e2e/state.spec.ts
// keeps that check ("Saved storage holding old values ... loads cleanly").
// "Ava" is a word in any case (labels are uppercased in CSS); "morning email" is a phrase. A line that has to name the
// old words (the migration that maps an old saved value) is allowed by its exact text, and an entry that no longer
// matches a line fails, so the list can't go stale.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
/** What the app ships or says: code, data, styles and static pages. Tests, specs and test helpers are left out: they assert these words are gone. */
const SHIPPED = /\.(ts|tsx|json|css|html|svg|js|mjs)$/
const isTest = (f: string) => /\.test\.|\.spec\.|[/\\]testing[/\\]|[/\\]e2e[/\\]/.test(f)
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-product', 'dist-product-test', '.wrangler'])
/** The roots the scan reads: the SPA, what it shares with the server, the Worker and hub, and the static pages. */
const ROOTS = ['src', 'shared', 'server', 'hub', 'worker', 'public', 'public-demo', 'index.html']

const PERSONA = /\bAva\b|morning email/i

/** Lines allowed to name the old words, by file and exact line text (trimmed). */
const ALLOWED: { file: string; line: string }[] = [
  // The saved-state migration: an older version saved the switch as 'When Ava works'.
  { file: 'src/state/store.ts', line: "// Earlier versions saved this switch as 'When Ava works' and then 'When agent works'." },
  { file: 'src/state/store.ts', line: "ambient: AMBIENTS.find(x => x === (r.ambient === 'When Ava works' || r.ambient === 'When agent works' ? 'When Inhouse agent works' : r.ambient)) ?? d.ambient," },
]

function walk(path: string): string[] {
  if (!statSync(path).isDirectory()) return SHIPPED.test(path) && !isTest(path) ? [path] : []
  return readdirSync(path).flatMap(name => (SKIP_DIRS.has(name) ? [] : walk(join(path, name))))
}

/** Every line of every shipped file under `root` that has a persona word, as `file:line text`, unless it's an allowed line. */
function personaHits(root: string, roots: string[], allowed: { file: string; line: string }[]): string[] {
  const hits: string[] = []
  for (const r of roots) {
    let files: string[]
    try { files = walk(join(root, r)) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; throw e }
    for (const f of files) {
      const rel = relative(root, f).split('\\').join('/')
      readFileSync(f, 'utf8').split('\n').forEach((text, i) => {
        if (PERSONA.test(text) && !allowed.some(a => a.file === rel && a.line === text.trim())) hits.push(`${rel}:${i + 1} ${text.trim().slice(0, 120)}`)
      })
    }
  }
  return hits
}

describe('no persona name and no morning email, in what the app can say', () => {
  it('the shipped tree has neither (e2e/no-persona.spec.ts reads the rendered page; this reads its source and data)', () => {
    expect(personaHits(APP, ROOTS, ALLOWED)).toEqual([])
  })

  it('every allowed line still exists, so the list can\'t go stale', () => {
    for (const a of ALLOWED) {
      const lines = readFileSync(join(APP, a.file), 'utf8').split('\n').map(l => l.trim())
      expect(lines, `${a.file} no longer has: ${a.line}`).toContain(a.line)
    }
  })

  it('the scan reads the demo\'s sample data and the roots it names', () => {
    // A scan that found no files would pass on any tree.
    const files = ROOTS.flatMap(r => { try { return walk(join(APP, r)) } catch { return [] } }).map(f => relative(APP, f).split('\\').join('/'))
    expect(files.length).toBeGreaterThan(400)
    expect(files).toContain('src/agent/sample-data/chat-script.json')
    expect(files).toContain('src/shell/Sidebar.tsx')
    expect(files.some(f => f.startsWith('server/prompt/'))).toBe(true)
  })

  describe('a planted word fails it', () => {
    let dir = ''
    afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = '' })
    const plant = (files: Record<string, string>) => {
      dir = mkdtempSync(join(tmpdir(), 'no-persona-'))
      for (const [p, text] of Object.entries(files)) { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), text) }
      return personaHits(dir, ROOTS, [])
    }

    it('in a screen', () => {
      expect(plant({ 'src/screens/Planted.tsx': 'export const Planted = () => <h1>Hi Ava, good morning</h1>\n' })).toEqual([
        'src/screens/Planted.tsx:1 export const Planted = () => <h1>Hi Ava, good morning</h1>',
      ])
    })
    it('in sample data', () => {
      expect(plant({ 'src/agent/sample-data/planted.json': '{\n  "title": "Your morning email is ready"\n}\n' })).toEqual([
        'src/agent/sample-data/planted.json:2 "title": "Your morning email is ready"',
      ])
    })
    it('in the prompt, a style rule, a static page and an svg title, in any case', () => {
      const hits = plant({
        'server/prompt/planted.ts': "export const P = 'You are AVA.'\n",
        'src/planted.css': '.x::after { content: "ava" }\n',
        'public-demo/planted.html': '<p>Ask Ava</p>\n',
        'public/planted.svg': '<svg><title>Morning Email</title></svg>\n',
      })
      expect(hits.map(h => h.split(':')[0]).sort()).toEqual(['public-demo/planted.html', 'public/planted.svg', 'server/prompt/planted.ts', 'src/planted.css'])
    })
    it('and not by a lookalike word, a test file or a file outside the roots', () => {
      expect(plant({
        'src/screens/Lookalikes.tsx': 'const x = ["Java", "Avalon", "Havana", "AvaScript"]\n',
        'src/screens/Planted.test.tsx': "expect(text).not.toMatch(/Ava/)\n// Ava\n",
        'e2e/planted.ts': '// Ava\n',
        'docs/planted.json': '"Ava"\n',
      })).toEqual([])
    })
    it('an allowed line passes only on its exact text', () => {
      dir = mkdtempSync(join(tmpdir(), 'no-persona-'))
      mkdirSync(join(dir, 'src'))
      writeFileSync(join(dir, 'src/a.ts'), "// old 'When Ava works'\n// old 'When Ava works' and more\n")
      expect(personaHits(dir, ['src'], [{ file: 'src/a.ts', line: "// old 'When Ava works'" }])).toEqual(["src/a.ts:2 // old 'When Ava works' and more"])
    })
  })
})
