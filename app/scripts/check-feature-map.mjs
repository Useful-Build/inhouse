// ci's changes job (every event, the merge queue too): the feature map stays true and findable. The root index links
// one file per area under docs/features/, and across the index and those files:
//   1. every path a `Covered:` field names exists (paths are relative to app/, as the specs name them), and it names no
//      spec or test without its folder;
//   2. every Playwright spec under app/e2e/ is named by its path somewhere, or listed under the index's
//      "## Unmapped specs" heading (and a listed spec must exist and be named nowhere else);
//   3. no brace shorthand in a path (`e2e/api/{a,b}.spec.ts`): a grep for one spec's path must find it;
//   4. no line over 1,000 characters;
//   5. every file in docs/features/ is linked from the index.
// Same command locally and in CI, from the repo root: node app/scripts/check-feature-map.mjs FEATURE_MAP.md
// The index comes in as an argument, so no app code names it and a map-only PR keeps the docs-only fast path.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const MAX_LINE = 1000
// Longer extensions first and a word end after, so `Today.tsx` is read whole, never as `Today.ts` (nor `a.json` as `a.js`).
const PATH = /(?<![\w/.-])(?:app\/)?((?:e2e|src|server|shared|hub|runner|ops|evals|build-support|scripts|test|worker)\/[\w./@[\]-]+\.(?:tsx|ts|mts|mjs|jsonc|json|js|md)(?!\w))/g
// A spec or test file with no folder before it: no existence check would read it, and a grep for its path misses it.
const BARE_TEST = /(?<![\w/.@[\]-])[\w.@[\]-]+\.(?:test|spec)\.(?:tsx|ts|mts|mjs|js)(?!\w)/g
const BRACES = /`[^`\s]*\/[^`\s]*\{[^`}]*,[^`}]*\}[^`\s]*`/g
const UNMAPPED = /^## Unmapped specs\s*$/m

// The `Covered:` fields of one file: the line that starts one and its continuation lines (indented 4 or more).
export function coveredFields(text) {
  const out = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s{0,3}Covered:/.test(lines[i])) continue
    const field = { line: i + 1, text: lines[i] }
    while (i + 1 < lines.length && /^\s{4,}\S/.test(lines[i + 1])) field.text += ' ' + lines[++i].trim()
    out.push(field)
  }
  return out
}

// The index's "## Unmapped specs" section (to the next heading), split out: the specs it lists (each list item's first
// backticked path) and the index without it, so a listed spec doesn't count as named.
export function splitUnmapped(index) {
  const m = UNMAPPED.exec(index)
  if (!m) return { listed: [], rest: index }
  const after = index.slice(m.index + m[0].length)
  const end = after.search(/^## /m)
  const section = end < 0 ? after : after.slice(0, end)
  return {
    listed: [...section.matchAll(/^- `([^`]+)`/gm)].map(x => x[1]),
    rest: index.slice(0, m.index) + (end < 0 ? '' : after.slice(end)),
  }
}

// files: [{ name, text }], the index first. specs: every spec path relative to app/. exists: path relative to app/ -> bool.
export function checkMap({ files, specs, exists, featureFiles, linked }) {
  const errors = []
  for (const f of files) {
    f.text.split('\n').forEach((l, i) => {
      if (l.length > MAX_LINE) errors.push(`${f.name}:${i + 1}: line is ${l.length} characters (cap ${MAX_LINE}); wrap it`)
    })
    for (const m of f.text.matchAll(BRACES)) errors.push(`${f.name}: brace shorthand ${m[0]}: name each path in full`)
    for (const field of coveredFields(f.text)) {
      for (const m of field.text.matchAll(PATH)) {
        if (!exists(m[1])) errors.push(`${f.name}:${field.line}: Covered names ${m[1]}, which doesn't exist`)
      }
      for (const [name] of field.text.matchAll(BARE_TEST)) {
        errors.push(`${f.name}:${field.line}: Covered names ${name} without its folder: write its path from app/`)
      }
    }
  }
  for (const name of featureFiles) if (!linked.has(name)) errors.push(`docs/features/${name}: not linked from the index`)
  const { listed: unmapped, rest } = splitUnmapped(files[0].text)
  const named = new Set()
  for (const text of [rest, ...files.slice(1).map(f => f.text)]) for (const m of text.matchAll(PATH)) named.add(m[1])
  for (const s of unmapped) {
    if (!specs.includes(s)) errors.push(`Unmapped specs lists ${s}, which doesn't exist`)
    else if (named.has(s)) errors.push(`Unmapped specs lists ${s}, which the map names: drop it from the list`)
  }
  for (const s of specs) {
    if (!named.has(s) && !unmapped.includes(s)) errors.push(`${s}: no area names it; add it to its entry's Covered line or to Unmapped specs`)
  }
  return errors
}

function main() {
  const indexPath = process.argv[2]
  if (!indexPath) {
    console.error('usage: node app/scripts/check-feature-map.mjs <path to the feature map index>')
    process.exit(2)
  }
  const root = dirname(indexPath)
  const app = join(root, 'app')
  const featuresDir = join(root, 'docs', 'features')
  const index = readFileSync(indexPath, 'utf8')
  const linked = new Set([...index.matchAll(/\]\(docs\/features\/([\w.-]+\.md)\)/g)].map(m => m[1]))
  const featureFiles = existsSync(featuresDir) ? readdirSync(featuresDir).filter(f => f.endsWith('.md')) : []
  const files = [{ name: indexPath, text: index }]
  for (const name of linked) {
    const p = join(featuresDir, name)
    if (!existsSync(p)) { console.error(`${indexPath}: links docs/features/${name}, which doesn't exist`); process.exit(1) }
    files.push({ name: `docs/features/${name}`, text: readFileSync(p, 'utf8') })
  }
  const specs = readdirSync(join(app, 'e2e'), { recursive: true }).filter(f => f.endsWith('.spec.ts')).map(f => `e2e/${f}`).sort()
  const errors = checkMap({ files, specs, exists: p => existsSync(join(app, p)), featureFiles, linked })
  if (errors.length === 0) {
    console.log(`feature map: ${files.length - 1} area files, every Covered path exists, every spec named or listed unmapped`)
    return
  }
  console.error(`feature map: ${errors.length} problem(s):`)
  for (const e of errors) console.error(`  ${e}`)
  process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
