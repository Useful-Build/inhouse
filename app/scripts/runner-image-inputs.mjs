#!/usr/bin/env node
// Does a change reach the runner image or its container probes? ci.yml's runner job builds the image, starts it and
// runs the probes (about 6 minutes) only when it does. The inputs are derived, never listed by hand (a hand list once
// missed shared/chat-title.ts, which the Dockerfile copies in):
//   - the runner package, app/runner/ whole: the Dockerfile and its dockerignore, image/, the probes and build.sh;
//   - every build-context path the Dockerfile reads: COPY and ADD sources, and RUN bind mounts that name no stage
//     (the context is app/, as ci.yml builds it);
//   - every repo file the probe bundle imports (esbuild's metafile over image/probes/*.ts), such as app/test/scripted-model/.
// Packages stay out of the import walk: their versions are in the runner's lockfile, under app/runner/. A Dockerfile
// form this can't read, or a probe bundle that fails, fails loud rather than guess.
//
// Usage, after `npm ci` in app/runner/: node app/scripts/runner-image-inputs.mjs --files <one changed path per line>
//   Paths are from the repo root. Prints the inputs and `runner-image: changed|unchanged (<why>)`, and writes
//   changed=true|false and why=<...> to GITHUB_OUTPUT when it's set. No changed files means changed (unsure: run it).
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const runnerDir = path.join(repo, 'app/runner')

/** The build-context paths (relative to app/, globs kept) a Dockerfile's text reads. Throws on what it can't read. */
export function dockerfileInputs(text) {
  const lines = text.split('\n')
  if (lines.some(l => /^#\s*escape\s*=/i.test(l))) throw new Error('a Dockerfile escape directive is not supported')
  // Docker drops comment lines, even inside a continued instruction, then joins the continuations.
  const joined = lines.filter(l => !/^\s*#/.test(l)).join('\n').replace(/\\[ \t]*\n/g, ' ')
  const inputs = []
  for (const line of joined.split('\n')) {
    const m = /^\s*(\w+)\s+(.*)$/.exec(line)
    if (!m) continue
    const [, word, rest] = m
    const op = word.toUpperCase()
    if (op === 'COPY' || op === 'ADD') inputs.push(...copySources(op, rest.trim()))
    else if (op === 'RUN') inputs.push(...bindSources(rest.trim()))
  }
  return [...new Set(inputs)]
}

function copySources(op, rest) {
  if (rest.includes('<<')) throw new Error(`a heredoc in ${op} is not supported: ${op} ${rest}`)
  const [tokens, args] = leadingFlags(rest)
  // A stage's files, not the context's.
  if (tokens.some(t => t.startsWith('--from='))) return []
  let parts
  if (args.startsWith('[')) {
    try { parts = JSON.parse(args) } catch { throw new Error(`a bad JSON form: ${op} ${rest}`) }
    if (!Array.isArray(parts) || !parts.every(p => typeof p === 'string')) throw new Error(`a bad JSON form: ${op} ${rest}`)
  } else {
    if (/["'$]/.test(args)) throw new Error(`quotes or variables in ${op} are not supported: ${op} ${rest}`)
    parts = args.split(/\s+/).filter(Boolean)
  }
  if (parts.length < 2) throw new Error(`${op} needs a source and a destination: ${op} ${rest}`)
  // ADD's URLs and git repos aren't in the context; their pins (--checksum) are in the Dockerfile, an input itself.
  return parts.slice(0, -1).filter(s => !(op === 'ADD' && /^(https?:\/\/|git@)/.test(s))).map(contextPath)
}

function bindSources(rest) {
  const out = []
  for (const flag of leadingFlags(rest)[0]) {
    if (!flag.startsWith('--mount=')) continue
    const spec = flag.slice('--mount='.length)
    const opts = Object.fromEntries(spec.split(',').map(kv => { const i = kv.indexOf('='); return i < 0 ? [kv, ''] : [kv.slice(0, i), kv.slice(i + 1)] }))
    const type = opts.type ?? 'bind'
    if (type === 'bind' && opts.from === undefined) out.push(contextPath(opts.source ?? opts.src ?? '.'))
  }
  return out
}

/** An instruction's leading --flags (only those: a RUN's command may say --mount= too) and the text after them. */
function leadingFlags(rest) {
  const flags = []
  let args = rest
  for (let m; (m = /^(--\S+)\s+/.exec(args)); args = args.slice(m[0].length)) flags.push(m[1])
  return [flags, args]
}

function contextPath(p) {
  // Docker's [...] classes would need a matcher of their own; none is used, so one fails loud instead of under-matching.
  if (/[[\]]/.test(p)) throw new Error(`a [...] pattern in a source is not supported: ${p}`)
  const norm = path.posix.normalize(p.replace(/^\/+/, '')).replace(/\/+$/, '')
  if (norm === '..' || norm.startsWith('../')) throw new Error(`${p} is outside the build context`)
  return norm === '' ? '.' : norm
}

/** One test per input (repo-relative, globs as in Docker: * and ? within a path segment): the input itself or a file under it. */
export function matcher(inputs) {
  const tests = inputs.map(input => {
    if (input === '.' || input === '') return () => true
    const re = new RegExp(`^${input.split('/').map(seg => seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('/')}(/|$)`)
    return f => re.test(f)
  })
  return file => inputs.find((_, i) => tests[i](file))
}

/** The decision for a list of changed repo paths. */
export function decide(files, inputs) {
  if (!files.length) return { changed: true, why: 'no changed files to compare, so it runs' }
  const reach = matcher(inputs)
  for (const f of files) {
    const hit = reach(f)
    if (hit) return { changed: true, why: `${f} is an image input (${hit})` }
  }
  return { changed: false, why: `none of the ${files.length} changed files is an image input` }
}

/** The repo files the probe bundle imports, from esbuild's metafile (the runner's own esbuild). */
export async function probeInputs() {
  const esbuild = createRequire(path.join(runnerDir, 'package.json'))('esbuild')
  const probes = path.join(runnerDir, 'image/probes')
  const entryPoints = readdirSync(probes).filter(f => f.endsWith('.ts')).map(f => path.join(probes, f))
  if (!entryPoints.length) throw new Error(`no probe entries in ${probes}`)
  const { metafile } = await esbuild.build({
    entryPoints, bundle: true, platform: 'node', format: 'esm', packages: 'external',
    write: false, metafile: true, outdir: path.join(runnerDir, '.probe-inputs'), absWorkingDir: runnerDir, logLevel: 'silent',
  })
  return Object.keys(metafile.inputs).map(k => {
    const rel = path.relative(repo, path.resolve(runnerDir, k)).split(path.sep).join('/')
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`a probe input outside the repo: ${k}`)
    return rel
  })
}

export async function imageInputs() {
  const docker = dockerfileInputs(readFileSync(path.join(runnerDir, 'Dockerfile'), 'utf8'))
    .map(p => (p === '.' ? 'app' : `app/${p}`))
  const outside = (await probeInputs()).filter(p => !p.startsWith('app/runner/'))
  return covering(['app/runner', ...docker, ...outside])
}

/** The inputs without those a wider one already covers (app/runner/src under app/runner), for a readable log. */
export function covering(inputs) {
  const all = [...new Set(inputs)]
  return all.filter(p => !all.some(q => q !== p && matcher([q])(p)))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const i = process.argv.indexOf('--files')
  if (i < 0 || !process.argv[i + 1]) { console.error('usage: runner-image-inputs.mjs --files <file>'); process.exit(2) }
  const files = readFileSync(process.argv[i + 1], 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
  const inputs = await imageInputs()
  console.log(`The runner image's inputs (${inputs.length}):`)
  for (const p of inputs) console.log(`  ${p}`)
  const { changed, why } = decide(files, inputs)
  console.log(`runner-image: ${changed ? 'changed' : 'unchanged'} (${why})`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\nwhy=${why.replace(/\n/g, ' ')}\n`)
}
