// What the tests that scan the app's own source share: the files under a folder, a file's text, and what it imports.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
/** A file's text, by its path from app/. */
export const readApp = (path: string): string => readFileSync(join(APP, path), 'utf8')
/** Every file under app/`dir` whose name `ext` matches, by its path from app/. Tests and their `testing/` folders are left out. */
export const sourceFiles = (dir: string, ext = /\.tsx?$/): string[] =>
  readdirSync(join(APP, dir), { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && ext.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name))
    .map(e => relative(APP, join(e.parentPath, e.name)))
    .filter(path => !/(^|\/)testing\//.test(path))
/**
 * The modules a file imports at run time (`import type` is erased by the build). A dynamic `import()` is not one. Either
 * quote: the base-owned components/ui files use double quotes.
 */
export const runtimeImports = (src: string): string[] => [...src.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\bfrom\s+)?(['"])([^'"]+)\1/gm)].map(m => m[2]!)
