// Every Durable Object reach in the product Worker and the hub goes through `homeObject` (shared/home-region.ts), so
// each new object starts in the brand's home region. Ways it can fail, written down first:
//  1. code reaches an object without the seam (a bare `getByName`, a binding's `get`, `get` with an id made in place,
//     an id that doesn't come from a name), so that one object skips the hint;
//  2. the scan reads no files or no namespaces, so it passes by seeing nothing.
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))

/** The Durable Object bindings a deployable config declares (`durable_objects.bindings[].name`). */
function objectBindings(config: string): string[] {
  const text = readFileSync(join(APP, config), 'utf8')
  return [...text.matchAll(/\{\s*"name":\s*"(\w+)",\s*"class_name":/g)].map(m => m[1]!)
}

describe('every Durable Object reach goes through homeObject', () => {
  it('no source file in server/, hub/ or ops/ reaches an object any other way', () => {
    const bindings = [...objectBindings('wrangler.product.jsonc'), ...objectBindings('wrangler.hub.jsonc')]
    expect(bindings.sort()).toEqual(['BRAND_AGENT', 'RUNNER', 'SHOPIFY_WRITE_SIGNIN', 'SIGNIN'])
    const bypasses = [
      // Any namespace, under any name: the seam is the one caller of getByName.
      /\.getByName\(/,
      // A binding's own `get`.
      new RegExp(`\\b(?:${bindings.join('|')})\\??\\.get\\(`),
      // Any id made outside the seam, wherever it is later used (an alias, another line, a jurisdiction's namespace):
      // without an id there is nothing to `get`. The one use left is an object checking its own id by name.
      /^(?!.*\.id\.equals\().*\.idFromName\(/,
      /\.idFromString\(|\.newUniqueId\(/,
    ]
    const files = ['server', 'hub', 'ops'].flatMap(dir =>
      globSync('**/*.ts', { cwd: join(APP, dir) })
        .filter(f => !f.split('/').includes('node_modules') && !f.endsWith('.test.ts') && !f.endsWith('worker-configuration.d.ts'))
        .map(f => `${dir}/${f}`),
    )
    expect(files.length).toBeGreaterThan(500)
    const hits = files.flatMap(f =>
      readFileSync(join(APP, f), 'utf8')
        .split('\n')
        // A comment may name the call it describes.
        .flatMap((line, i) => (!/^\s*(?:\/\/|\/?\*)/.test(line) && bypasses.some(re => re.test(line)) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(hits, 'reach these objects with homeObject (shared/home-region.ts), so a new object starts in the home region').toEqual([])
  })
})
