// What counts as a product line and what counts as a test line. Pure: no I/O. The weekly count (count.mjs) and the
// PR size gate (pr-size.mjs, run by ci.yml's pr-gates) both sort a file with `classify`, so they always agree.
//
// Only hand-written code counts: TypeScript and JavaScript files. Documents, JSON, lockfiles, CSS, SQL, images and
// snapshots are never counted (the 2026-12-05 health audit counted the same extensions, so the numbers stay comparable).
// A counted file is `product` or `test`; every other file is `skip` with a reason, so a report can show them apart:
//   not-code    any other extension (lockfiles, docs, JSON, images, CSS, SQL)
//   excluded    under node_modules, or under a build root's dist folder (never tracked; a guard, not a rule)
//   attributes  marked `linguist-generated` in .gitattributes
// .gitattributes is the only way a code file becomes "generated": no folder or file-name pattern does it, so a folder
// named public, gen or out, or a file named x.gen.ts, always counts. Both tools read tracked files only.

export const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const EXCLUDED = /(?:^|\/)node_modules\/|^app\/(?:(?:hub|runner)\/)?dist(?:-[^/]+)?\//
/** Test code: test and spec files, and the folders and helpers that only tests use. Matched on "/" + path. */
const TEST = /(?:\.test\.|\.spec\.|\.property\.|\/__tests__\/|\/test\/|\/tests\/|\/e2e\/|\/evals?\/|\/fixtures\/|\/__mocks__\/|\/testing\/|\/mocks?\/|\/test-support\/|test-helpers|\/testkit)/

/**
 * The security core: write paths, egress, auth and credentials, the sandbox boundary. REVIEW.md's Lane 3 and 4 paths
 * (scripts/gate/lanes.mjs) are the source; a PR's ratio warning is looser here (3.0, not 2.0) because these tests carry
 * the product's promises about client data and money. Matched on the path without a leading slash.
 */
const SECURITY_CORE = [
  /^app\/server\/(?:egress|permissions|outbox|usage|auth|notify-slack|migrations)\//,
  /^app\/server\/do\/brand-agent\//,
  /^app\/server\/(?:routes|access-matrix)\.ts$/,
  /^app\/hub\/(?:oauth|crypto|signin|scope|connections|outbox-entry)\//,
  /^app\/hub\/connectors\/[^/]+\/write\//,
  /^app\/hub\/packs\/[^/]+\/(?:write|signin|scope)\//,
  /^app\/runner\/(?:src|test)\/(?:guards|proxy)\//,
]
export const isSecurityCore = path => SECURITY_CORE.some(re => re.test(path))

const SET = /^linguist-generated(?:=true)?$/
const UNSET = /^(?:-linguist-generated|linguist-generated=false)$/

/**
 * The patterns a .gitattributes text marks `linguist-generated` (set, or `=true`; a later `-linguist-generated` or
 * `=false` line for the same pattern unsets it). Only a line that sets or unsets `linguist-generated` is read: any other
 * attribute line (`*.[ch] text`, `/docs/** export-ignore`) is ignored, whatever its pattern looks like. A pattern on a
 * line that does set or unset it must be one this reads exactly (a path, `*` and `**`), or it throws, so a typo can't
 * quietly stop a file from being skipped.
 */
export function generatedPatterns(gitattributes) {
  const patterns = new Map()
  for (const raw of gitattributes.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const [pattern, ...attrs] = line.split(/\s+/)
    const set = attrs.some(a => SET.test(a))
    const unset = attrs.some(a => UNSET.test(a))
    if (!set && !unset) continue
    if (/[[\]?\\"!]/.test(pattern) || pattern.startsWith('/')) throw new Error(`.gitattributes: can't read the pattern ${JSON.stringify(pattern)} (exact paths, * and ** only, no leading slash)`)
    // Git applies a line's attributes in order, so the last of them wins on one line.
    for (const a of attrs) {
      if (SET.test(a)) patterns.set(pattern, true)
      else if (UNSET.test(a)) patterns.set(pattern, false)
    }
  }
  return [...patterns].filter(([, on]) => on).map(([p]) => p)
}

/** A .gitattributes pattern as a regexp over a path from the repo root. `*` stays in a folder, `**` crosses folders. */
function patternRegExp(pattern) {
  const body = pattern.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*\*\/|\*\*|\*/g, m => (m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : '[^/]*'))
  // With no slash, git matches the name at any depth.
  return new RegExp(pattern.includes('/') ? `^${body}$` : `(?:^|/)${body}$`)
}

/** `classify(path)` for a repo's .gitattributes text: { kind: 'product' | 'test' | 'skip', reason?, area }. */
export function makeClassifier(gitattributes = '') {
  const generated = generatedPatterns(gitattributes).map(patternRegExp)
  return function classify(path) {
    const area = areaOf(path)
    if (!CODE_FILE.test(path)) return { kind: 'skip', reason: 'not-code', area }
    if (EXCLUDED.test(path)) return { kind: 'skip', reason: 'excluded', area }
    if (generated.some(re => re.test(path))) return { kind: 'skip', reason: 'attributes', area }
    return { kind: TEST.test(`/${path}`) ? 'test' : 'product', area }
  }
}

/** `app/<area>/...` is `<area>`; a file straight under app/ is `(app root)`; anything else is its first folder. */
export function areaOf(path) {
  const parts = path.split('/')
  if (parts[0] !== 'app') return parts.length > 1 ? parts[0] : '(repo root)'
  return parts.length > 2 ? parts[1] : '(app root)'
}

/** test / product, or null when there are no product lines (the ratio is undefined, never infinite). */
export const ratio = (test, product) => (product > 0 ? test / product : null)
export const showRatio = r => (r === null ? 'undefined' : r.toFixed(2))
