// Today's first load has a gzip budget (scripts/check-bundle.mjs), and zod's runtime is ~360 KB of source. The
// client files in the entry (the mock, the HTTP client, the types) therefore take only plain values from shared/contract:
// the lists in keys.ts, the settings table, the error constants. A schema (anything from a file that imports zod) belongs
// to the server and the tests. Fails when one of them imports a value from another contract file, or when a plain
// module starts importing something at run time.
import { describe, expect, it } from 'vitest'
import { readApp as read, runtimeImports, sourceFiles } from './source-scan.ts'

/** The files the mock, the HTTP client and the store are split into: the entry files above only re-export them. */
const SPLIT_PARTS = [
  'src/agent/http/client-shared.ts', 'src/agent/http/client-reads.ts', 'src/agent/http/client-writes.ts',
  'src/agent/mock-core.ts', 'src/agent/mock-data.ts', 'src/agent/mock-records.ts', 'src/agent/mock-saved.ts',
  'src/state/store-approvals.ts', 'src/state/store-demo.ts', 'src/state/store-helpers.ts', 'src/state/store-hooks.ts',
  'src/state/store-navigation.ts', 'src/state/store-session.ts', 'src/state/store-toasts.ts', 'src/state/store-types.ts',
]
const PLAIN = ['keys', 'settings-table', 'error-codes', 'chat-codes', 'today-kinds']

describe('runtimeImports', () => {
  it('reads multi-line imports and re-exports, and skips type-only ones', () => {
    const src = ["import {", '  a,', '  b,', "} from '../x'", "export {", '  c', "} from '../y'", "import './side'", "import type {", ' T', "} from '../t'", "const s = 1"].join('\n')
    expect(runtimeImports(src)).toEqual(['../x', '../y', './side'])
  })
})

describe('the entry reaches no zod', () => {
  it('each entry file takes only plain values from shared/contract', () => {
    for (const file of ['src/agent/mock.ts', 'src/agent/http/client.ts', 'src/agent/types.ts', 'src/state/store.ts', 'src/state/derive.ts',
      'src/agent/http/files.ts', 'src/screens/chat/upload.ts', 'src/state/pending-files.ts', ...SPLIT_PARTS]) {
      const contract = runtimeImports(read(file)).filter(i => i.includes('shared/contract'))
      for (const i of contract) expect(PLAIN, `${file} imports ${i}`).toContain(i.split('/').pop()!.replace(/\.ts$/, ''))
    }
  })
  it('each plain shared/contract module imports nothing at run time', () => {
    for (const name of PLAIN) expect(runtimeImports(read(`shared/contract/${name}.ts`)), name).toEqual([])
  })
})

describe('the upload and download code loads with the first file, not with Today', () => {
  // Today's first load has a budget: files.ts and chat/upload.ts load lazily (a dynamic import in the client, the chat chunk for the store).
  const LAZY = [/\/files$/, /chat\/upload$/]
  it('each file imports them only as types or at run time later', () => {
    for (const file of ['src/agent/http/client.ts', 'src/state/store.ts', 'src/components/Composer.tsx', 'src/screens/Chats.tsx', ...SPLIT_PARTS]) {
      for (const i of runtimeImports(read(file))) for (const re of LAZY) expect(re.test(i), `${file} imports ${i} up front`).toBe(false)
    }
  })
})

describe('the screens Today does not need load on first visit, not with the entry', () => {
  // Today and Chats stay in the entry; every other screen is a
  // lazy route in App.tsx (a dynamic import), and nothing else in src imports one at run time (that would pull it back in).
  const LAZY_SCREENS = ['Approvals', 'Routines', 'Activity', 'Tools', 'Skills', 'Memory', 'Library', 'Usage', 'Settings']
  it('each lazy screen is a dynamic import in App.tsx and imported at run time nowhere else', () => {
    for (const name of LAZY_SCREENS) {
      const app = read('src/App.tsx')
      expect(app, `${name} is not lazy in App.tsx`).toMatch(new RegExp(`chunk\\(\\(\\) => import\\('\\./screens/${name}'\\)\\)`))
      const re = new RegExp(`(^|/)screens/${name}(\\.tsx?)?$|^\\./${name}$`)
      for (const file of sourceFiles('src')) {
        const hit = runtimeImports(read(file)).filter(i => re.test(i))
        expect(hit, `${file} imports ${name} up front`).toEqual([])
      }
    }
  })
})

/** App.tsx's idle prefetch list (`PREFETCH`), and the name of the chunk (lib/lazy-route.tsx) a file is loaded through. */
const prefetchList = () => { const app = read('src/App.tsx'); return app.slice(app.indexOf('const PREFETCH'), app.indexOf('\n]', app.indexOf('const PREFETCH'))) }
const chunkName = (path: string) => new RegExp(`const (\\w+) = chunk\\(\\(\\) => import\\('${path.replaceAll('.', '\\.')}'\\)\\)`).exec(read('src/App.tsx'))?.[1]

describe('the five screens moved out of the entry are prefetched when the shell is idle', () => {
  // So a first visit finds its chunk already loaded, and (U-10) the page renders at once. Library, Usage and Settings are not prefetched.
  it("each screen's chunk is one named chunk, loaded by its routes and by the prefetch list", () => {
    for (const name of ['Approvals', 'Routines', 'Activity', 'Tools', 'Skills', 'Memory']) {
      const c = chunkName(`./screens/${name}`)
      expect(c, `${name} has a named chunk in App.tsx`).toBeDefined()
      expect(prefetchList(), name).toContain(`${c}.load`)
      expect(read('src/App.tsx').split(`import('./screens/${name}')`).length - 1, `${name}: one import per file (U-10)`).toBe(1)
    }
  })
  it('Library, Usage and Settings are not prefetched', () => {
    for (const name of ['Library', 'Usage', 'Settings']) {
      expect(read('src/App.tsx').split(`import('./screens/${name}')`).length - 1, name).toBe(1)
      expect(prefetchList(), name).not.toContain(name)
    }
  })
})

describe('the New chat prompt cards load with the page', () => {
  // Blank New chat centres its composer on the cards' height: when PromptBento was a lazy chunk, the composer painted low
  // with no cards and jumped up when they arrived, on every load. Don't win budget bytes back by making it lazy again.
  it('ui/chat.tsx imports PromptBento up front', () => {
    expect(runtimeImports(read('src/ui/chat.tsx'))).toContain('./PromptBento')
  })
  it('nothing in src imports PromptBento lazily', () => {
    for (const file of sourceFiles('src')) expect(read(file), `${file} imports PromptBento lazily`).not.toMatch(/import\(\s*['"][^'"]*PromptBento['"]/)
  })
})

describe('what opens only on a click loads then, not with Today', () => {
  it("the sample skills' instructions are a dynamic import in the data layer, and nothing imports them up front", () => {
    expect(read('src/agent/data.ts')).toContain("await import('@sample/skill-bodies.json')")
    for (const file of sourceFiles('src')) expect(runtimeImports(read(file)).filter(i => /skill-bodies/.test(i)), `${file} imports the skill bodies up front`).toEqual([])
  })
  it("the demo Library's files are the demo Library's own chunk, and nothing else imports them", () => {
    expect(read('src/agent/mock-data.ts')).toContain("import('./mock-library')")
    const upFront = sourceFiles('src').filter(f => runtimeImports(read(f)).some(i => /\/(library\.json|mock-library)$/.test(i)))
    expect(upFront).toEqual(['src/agent/mock-library.ts'])
  })
  for (const name of ['ProblemPanel']) {
    it(`${name} is a lazy route in App.tsx and prefetched, and imported at run time nowhere else`, () => {
      const app = read('src/App.tsx')
      const c = chunkName(`./overlays/${name}`)
      expect(c, `${name} has a named chunk in App.tsx`).toBeDefined()
      expect(app).toMatch(new RegExp(`lazyRoute\\(${c}, `))
      expect(prefetchList()).toContain(`${c}.load`)
      expect(app.split(`import('./overlays/${name}')`).length - 1).toBe(1)
      for (const file of sourceFiles('src')) expect(runtimeImports(read(file)).filter(i => new RegExp(`overlays/${name}$`).test(i)), `${file} imports ${name} up front`).toEqual([])
    })
  }
})
