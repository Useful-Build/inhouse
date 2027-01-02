// Today's first load has a gzip budget (scripts/check-bundle.mjs) with little room. Walks the static import graph
// from the entry (src/main.tsx, both clients) and checks what must stay out of it: the command palette and cmdk (loaded
// when the palette first opens, or on idle) and the base Code Block (only the trace window's drawer and the markdown
// renderer use it, both lazy). Ways they come back, written first: App.tsx or another file imports CommandPalette at run
// time instead of the lazy route; a file in the entry imports `cmdk` or `components/ui/command`; trace.tsx (in the entry
// through the steps line) or the `src/ui/agent` barrel names the Code Block again; Parts.tsx imports the action card
// (AskCard.tsx) instead of its stand-in (ask-part.tsx). A dynamic `import()` is not an edge.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runtimeImports } from './source-scan.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
/** vite.config.ts's aliases the client uses: `@client` is either client, so both are walked. */
const ALIAS: Record<string, string[]> = {
  '@client': ['src/agent/client.demo.ts', 'src/agent/client.product.ts'],
}
const EXT = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
const file = (base: string) => {
  const hit = EXT.map(e => base + e).find(p => existsSync(p) && /\.tsx?$/.test(p))
  if (!hit) throw new Error(`entry-graph: cannot resolve ${base}`)
  return hit
}

/** Every source file and package the entry reaches through static imports. */
function entryGraph() {
  const files = new Set<string>()
  const packages = new Set<string>()
  const queue = [join(APP, 'src/main.tsx')]
  while (queue.length) {
    const f = queue.pop()!
    if (files.has(f)) continue
    files.add(f)
    for (const i of runtimeImports(readFileSync(f, 'utf8'))) {
      if (i.endsWith('.css') || i.endsWith('.json') || i.startsWith('@sample/')) continue
      if (ALIAS[i]) queue.push(...ALIAS[i].map(p => join(APP, p)))
      else if (i.startsWith('@/')) queue.push(file(join(APP, 'src', i.slice(2))))
      else if (i.startsWith('.')) queue.push(file(resolve(dirname(f), i)))
      // An `@name` with no scope is one of vite.config.ts's aliases: one this walk doesn't know would hide its edges.
      else if (/^@[^/]+$/.test(i)) throw new Error(`entry-graph: ${f.slice(APP.length)} imports the alias ${i}, which this walk doesn't resolve`)
      else packages.add(i)
    }
  }
  return { files: [...files].map(f => f.slice(APP.length)), packages }
}

describe("what stays out of Today's first load", () => {
  const { files, packages } = entryGraph()

  it('walks the real entry (the shell, Today, Chats, the steps line, and the base components through their double-quoted imports)', () => {
    for (const f of ['src/App.tsx', 'src/screens/Today.tsx', 'src/screens/Chats.tsx', 'src/ui/agent/trace.tsx', 'src/shell/shortcuts.ts', 'src/components/ui/toggle.tsx']) expect(files).toContain(f)
    expect([...packages]).toContain('radix-ui')
  })

  // The sample data is most of the demo's own first load. Its scripted answers wait for the chat engine, and notes about it
  // are in sample-data/README.md: in a file here, every visitor downloads them.
  it("the demo's sample data with the entry has no scripted answers and no notes of its own", () => {
    const sample = [...new Set(files.flatMap(f => [...readFileSync(join(APP, f), 'utf8').matchAll(/^import\s+(?!type\b).*'@sample\/([^']+)'/gm)].map(m => m[1])))]
    expect(sample).toContain('problems.json')
    expect(sample).not.toContain('chat-script.json')
    for (const f of sample) {
      const keys = Object.keys(JSON.parse(readFileSync(join(APP, 'src/agent/sample-data', f), 'utf8')) as object)
      expect(keys.filter(k => ['note', 'fieldGuide', 'rowShape'].includes(k)), f).toEqual([])
    }
  })

  it('the command palette and cmdk load on first open, not with the entry', () => {
    expect(files).not.toContain('src/overlays/CommandPalette.tsx')
    expect(files).not.toContain('src/components/ui/command.tsx')
    expect([...packages]).not.toContain('cmdk')
    // ...and it is still a lazy route, and in the idle prefetch list.
    const app = readFileSync(join(APP, 'src/App.tsx'), 'utf8')
    // U-10: one named chunk (lib/lazy-route.tsx) for the file, loaded by the route and by the prefetch list.
    const chunkVar = /const (\w+) = chunk\(\(\) => import\(['"]\.\/overlays\/CommandPalette['"]\)\)/.exec(app)?.[1]
    expect(chunkVar).toBeDefined()
    expect(app).toMatch(new RegExp(`lazyRoute\\(${chunkVar}, `))
    expect(/const PREFETCH\b[^\n]*\n([\s\S]*?)\n\]/.exec(app)?.[1]).toContain(`${chunkVar}.load`)
  })

  it('the dropdown (Radix Select) loads with the screens that use it, not with the entry', () => {
    // Only lazy screens use the Select; when it lived in ui/fields.tsx beside TAP and Confirm, Radix Select rode in with Today.
    expect(files).toContain('src/ui/fields.tsx')
    expect(files).not.toContain('src/ui/select-field.tsx')
    expect(files).not.toContain('src/components/ui/select.tsx')
  })

  it('the base Code Block loads with the trace window or the markdown renderer, not with the entry', () => {
    expect(files).not.toContain('src/components/ui/code-block.tsx')
    expect(files).not.toContain('src/ui/agent/code.tsx')
  })

  it("the chat's action card and the fold's hold load with the first chat that needs them, not with the entry", () => {
    // The card's stand-in is in the entry; the card, its rows and its words are not (ask-part.tsx).
    expect(files).toContain('src/screens/chat/ask-part.tsx')
    expect(files).toContain('src/screens/chat/memory-part.tsx')
    expect(files).not.toContain('src/screens/chat/MemoryCard.tsx')
    for (const f of ['src/screens/chat/AskCard.tsx', 'src/screens/chat/ask-card.ts', 'src/screens/chat/unreviewed.ts', 'src/screens/chat/ItemRow.tsx', 'src/ui/agent/fold-hold.tsx']) expect(files).not.toContain(f)
  })

  it('what the steps line and the sources row open to loads on demand: only their headers are in the entry', () => {
    expect(files).toContain('src/screens/chat/Steps.tsx')
    expect(files).toContain('src/screens/chat/lists-chunk.ts')
    expect(files).not.toContain('src/screens/chat/StepsLists.tsx')
    // Nor the helpers' rows and characters: only their chunk's loader is.
    expect(files).toContain('src/screens/chat/helpers-part.ts')
    for (const f of ['HelpersLine.tsx', 'HelperRows.tsx', 'HelperFace.tsx', 'helpers.ts', 'line-up.ts', 'past-words.ts']) expect(files).not.toContain(`src/screens/chat/${f}`)
    // And the idle prefetch loads it, so a first open never waits (App.tsx).
    expect(readFileSync(join(APP, 'src/App.tsx'), 'utf8')).toMatch(/^\s*listsChunk\.load,$/m)
  })

  it('what the bell and the account row open to, the phone drawer, and the cards an answer carries, load on demand: only their loaders are in the entry', () => {
    for (const f of ['src/overlays/Menus.tsx', 'src/overlays/menu-panels.ts', 'src/screens/chat/made-part.tsx', 'src/screens/chat/card-code.ts']) expect(files).toContain(f)
    for (const f of ['src/overlays/MenuPanels.tsx', 'src/ui/sheet.tsx', 'src/components/ui/sheet.tsx', 'src/screens/chat/MadeCards.tsx', 'src/screens/chat/RoutinePart.tsx', 'src/ui/agent/confirmation.tsx', 'src/components/ui/item.tsx']) expect(files).not.toContain(f)
    // The cards' code is in the idle prefetch. The menus' is asked for as the app starts, so a click right away, or offline, finds it.
    const app = readFileSync(join(APP, 'src/App.tsx'), 'utf8')
    expect(/const PREFETCH\b[^\n]*\n([\s\S]*?)\n\]/.exec(app)?.[1]).toContain('madeCode.load')
    expect(app).toMatch(/^menuPanels\.load\(\)/m)
  })
})
