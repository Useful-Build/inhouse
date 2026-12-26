// What a built client loads before Today shows: index.html's module script and modulepreload links, and every chunk they
// import statically. check-bundle.mjs weighs these files and check-product-build.mjs looks for viewers in them.
// Dynamic `import()` calls are the lazy routes and don't count.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// `import x from "./a.js"`, `import{a as b}from"./a.js"`, `import"./a.js"`, `export*from"./a.js"`. Not `import("./a.js")`.
const STATIC_IMPORT = /\b(?:import|export)\s*(?:[\w*${},\s]*?\s*from\s*)?["']([^"']+\.js)["']/g

/** The first load's files under `clientDir`, as absolute paths. Throws when index.html names none, or one is missing. */
export function firstLoadFiles(clientDir) {
  const fromRoot = href => resolve(clientDir, href.replace(/^\//, ''))
  const html = readFileSync(join(clientDir, 'index.html'), 'utf8')
  const queue = [
    ...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g),
    ...html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g),
  ].map(m => fromRoot(m[1]))
  if (queue.length === 0) throw new Error(`${clientDir}/index.html names no module script. The build output changed shape.`)
  const seen = new Set()
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    if (!existsSync(file)) throw new Error(`${file} is imported but missing from the build.`)
    seen.add(file)
    for (const m of readFileSync(file, 'utf8').matchAll(STATIC_IMPORT)) queue.push(m[1].startsWith('.') ? resolve(dirname(file), m[1]) : fromRoot(m[1]))
  }
  return [...seen]
}
