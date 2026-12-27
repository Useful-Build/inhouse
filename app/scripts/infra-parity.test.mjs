// Infrastructure, build-context, wrangler config, and CI workflow parity checks.
// Every invariant exports a pure checker and pairs the live repo assertion with a real-bug probe
// so a rule that stops firing fails here.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { parseAst } from 'rolldown/parseAst'
import { describe, expect, test } from 'vitest'

const APP_DIR = resolve(import.meta.dirname, '..')
const REPO_ROOT = resolve(APP_DIR, '..')

function walkFiles(dir, filter, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, filter, out)
    else if (filter(full)) out.push(full)
  }
  return out
}

const relPosix = (base, target) => relative(base, target).replaceAll('\\', '/')

// ---------------------------------------------------------------------------
// 1. Runner Dockerfile COPY & .dockerignore completeness
// ---------------------------------------------------------------------------

function extractSpecifiers(filePath, source) {
  const lang = filePath.endsWith('.tsx')
    ? 'tsx'
    : filePath.endsWith('.ts') || filePath.endsWith('.mts')
      ? 'ts'
      : 'js'
  const ast = parseAst(source, { lang })
  const specs = []
  const stack = [ast]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration') &&
      node.source &&
      typeof node.source.value === 'string'
    ) {
      specs.push(node.source.value)
    } else if (
      node.type === 'ImportExpression' &&
      node.source?.type === 'Literal' &&
      typeof node.source.value === 'string'
    ) {
      specs.push(node.source.value)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (item && typeof item === 'object') stack.push(item)
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        stack.push(value)
      }
    }
  }
  return specs
}

function resolveTsFile(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null
  const base = resolve(dirname(fromFile), specifier)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    join(base, 'index.ts'),
    join(base, 'index.js'),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return base
}

/** Collect every file outside `app/runner/` transitively imported by `app/runner/src/`. */
export function collectRunnerExternalImports(appDir = APP_DIR) {
  const runnerSrc = join(appDir, 'runner', 'src')
  const runnerRoot = join(appDir, 'runner')
  const queue = walkFiles(
    runnerSrc,
    f => /\.(?:ts|mts|js|mjs)$/.test(f) && !/\.(?:test|spec)\.[^/]+$/.test(f),
  )
  const visited = new Set(queue)
  const external = new Map() // app-relative posix path -> first importer (app-relative)

  while (queue.length > 0) {
    const file = queue.pop()
    const source = readFileSync(file, 'utf8')
    for (const spec of extractSpecifiers(file, source)) {
      const target = resolveTsFile(file, spec)
      if (!target) continue
      const inRunner = !relPosix(runnerRoot, target).startsWith('..')
      const relToApp = relPosix(appDir, target)
      if (!inRunner && !external.has(relToApp)) {
        external.set(relToApp, relPosix(appDir, file))
      }
      if (existsSync(target) && !visited.has(target)) {
        visited.add(target)
        queue.push(target)
      }
    }
  }
  return external
}

/** Parse COPY sources from the build stage (the first stage, `AS build`) of a Dockerfile. */
export function parseBuildStageCopySources(dockerfileText) {
  const sources = []
  let inBuildStage = false
  for (const rawLine of dockerfileText.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (/^FROM\s+/i.test(line)) {
      inBuildStage = /\bAS\s+build\b/i.test(line)
      continue
    }
    if (!inBuildStage) continue
    const m = /^COPY\s+(.+)$/i.exec(line)
    if (!m) continue
    // Drop --from=... / --chown=... flags; remaining tokens are <src...> <dst>
    const tokens = m[1].trim().split(/\s+/).filter(t => !t.startsWith('--'))
    if (tokens.length < 2) continue
    for (const src of tokens.slice(0, -1)) {
      sources.push(src.replace(/^\.\//, '').replace(/\/+$/, ''))
    }
  }
  return sources
}

export function parseDockerignoreAllowlist(dockerignoreText) {
  const allowed = []
  for (const rawLine of dockerignoreText.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('!')) {
      allowed.push(line.slice(1).replace(/^\.\//, '').replace(/\/+$/, ''))
    }
  }
  return allowed
}

const pathCoveredBy = (appRelPath, prefixes) =>
  prefixes.some(p => appRelPath === p || appRelPath.startsWith(`${p}/`))

export function checkRunnerDockerParity({ externalImports, dockerfileText, dockerignoreText }) {
  const copySources = parseBuildStageCopySources(dockerfileText)
  const allowPrefixes = parseDockerignoreAllowlist(dockerignoreText)
  const errors = []
  for (const [depPath, importer] of externalImports.entries()) {
    const normalized = posix.normalize(depPath)
    if (normalized.startsWith('..')) {
      errors.push(`${importer} imports ${normalized}, which escapes the app/ Docker build context`)
      continue
    }
    if (!pathCoveredBy(normalized, copySources)) {
      errors.push(
        `${importer} imports ${normalized}, which is missing from the runner Dockerfile build stage COPY list`,
      )
    }
    if (!pathCoveredBy(normalized, allowPrefixes)) {
      errors.push(
        `${importer} imports ${normalized}, which is excluded by app/runner/Dockerfile.dockerignore`,
      )
    }
  }
  return errors
}

// ---------------------------------------------------------------------------
// 2. Cross-wrangler config parity
// ---------------------------------------------------------------------------

/** Strip JSONC comments and trailing commas without touching comment-like text inside strings. */
export function parseJsonc(text) {
  let out = ''
  let i = 0
  let inString = false
  let escaped = false
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      i += 1
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1
    } else if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      i += 2
    } else {
      out += ch
      i += 1
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

export function checkWranglerParity(configs) {
  const errors = []
  const { product, test: testCfg, eval: evalCfg, hub, hubTest } = configs

  const productTrio = [
    ['wrangler.product.jsonc', product],
    ['wrangler.test.jsonc', testCfg],
    ['wrangler.eval.jsonc', evalCfg],
  ]

  for (const [name, cfg] of productTrio) {
    const flags = Array.isArray(cfg.compatibility_flags) ? cfg.compatibility_flags : []
    for (const required of ['enable_request_signal', 'global_fetch_strictly_public']) {
      if (!flags.includes(required)) {
        errors.push(`${name}: missing compatibility_flag "${required}"`)
      }
    }
    if (cfg.compatibility_date !== product.compatibility_date) {
      errors.push(
        `${name}: compatibility_date "${cfg.compatibility_date}" drifted from wrangler.product.jsonc "${product.compatibility_date}"`,
      )
    }
    if (cfg.assets?.not_found_handling !== 'none') {
      errors.push(`${name}: assets.not_found_handling must be "none" (got ${JSON.stringify(cfg.assets?.not_found_handling)})`)
    }
    if (!Array.isArray(cfg.assets?.run_worker_first) || !cfg.assets.run_worker_first.includes('/api/*')) {
      errors.push(`${name}: assets.run_worker_first must include "/api/*"`)
    }
    if (cfg.workers_dev !== false || cfg.preview_urls !== false) {
      errors.push(`${name}: workers_dev and preview_urls must both be explicitly false`)
    }
    if (JSON.stringify(cfg.durable_objects) !== JSON.stringify(product.durable_objects)) {
      errors.push(`${name}: durable_objects drifted from wrangler.product.jsonc`)
    }
    if (JSON.stringify(cfg.migrations) !== JSON.stringify(product.migrations)) {
      errors.push(`${name}: Durable Object migrations drifted from wrangler.product.jsonc`)
    }
    if (JSON.stringify(cfg.containers) !== JSON.stringify(product.containers)) {
      errors.push(`${name}: containers config drifted from wrangler.product.jsonc`)
    }
    const services = Array.isArray(cfg.services) ? cfg.services : []
    const hasHubRead = services.some(s => s.binding === 'HUB' && s.entrypoint === 'ReadGateway')
    const hasHubConnect = services.some(s => s.binding === 'HUB_CONNECT' && s.entrypoint === 'ConnectGateway')
    if (!hasHubRead) errors.push(`${name}: missing HUB -> ReadGateway service binding`)
    if (!hasHubConnect) errors.push(`${name}: missing HUB_CONNECT -> ConnectGateway service binding`)
  }

  for (const [name, cfg] of [
    ['wrangler.hub.jsonc', hub],
    ['wrangler.hub.test.jsonc', hubTest],
  ]) {
    const flags = Array.isArray(cfg.compatibility_flags) ? cfg.compatibility_flags : []
    if (!flags.includes('global_fetch_strictly_public')) {
      errors.push(`${name}: missing compatibility_flag "global_fetch_strictly_public"`)
    }
    if (cfg.workers_dev !== false || cfg.preview_urls !== false) {
      errors.push(`${name}: workers_dev and preview_urls must both be explicitly false`)
    }
  }
  if (hubTest.compatibility_date !== hub.compatibility_date) {
    errors.push(`wrangler.hub.test.jsonc: compatibility_date drifted from wrangler.hub.jsonc`)
  }
  if (JSON.stringify(hubTest.durable_objects) !== JSON.stringify(hub.durable_objects)) {
    errors.push(`wrangler.hub.test.jsonc: durable_objects drifted from wrangler.hub.jsonc`)
  }
  if (JSON.stringify(hubTest.migrations) !== JSON.stringify(hub.migrations)) {
    errors.push(`wrangler.hub.test.jsonc: migrations drifted from wrangler.hub.jsonc`)
  }
  if (JSON.stringify(hubTest.worker_loaders) !== JSON.stringify(hub.worker_loaders)) {
    errors.push(`wrangler.hub.test.jsonc: worker_loaders drifted from wrangler.hub.jsonc`)
  }
  if (hub.define?.__INHOUSE_HUB_TEST__ !== 'false') {
    errors.push(`wrangler.hub.jsonc: define.__INHOUSE_HUB_TEST__ must be "false"`)
  }
  if (hubTest.define?.__INHOUSE_HUB_TEST__ !== 'true') {
    errors.push(`wrangler.hub.test.jsonc: define.__INHOUSE_HUB_TEST__ must be "true"`)
  }
  return errors
}

// ---------------------------------------------------------------------------
// 3. CI workflow build-guard parity & GitHub 250-commit endpoint ban
// ---------------------------------------------------------------------------

export function checkCiBuildGuardParity(ciYmlText) {
  const errors = []
  const lines = ciYmlText.split('\n')
  let foundAny = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!/check-product-build\.mjs/.test(line) || line.trim().startsWith('#')) continue
    foundAny = true
    for (const required of ['build:product', 'build:product-test', 'build:product-eval']) {
      // Match whole script name (build:product shouldn't falsely match build:product-test)
      const re = new RegExp(`\\bnpm\\s+run\\s+${required}(?![\\w-])`)
      if (!re.test(line)) {
        errors.push(`ci.yml:${i + 1}: invokes check-product-build.mjs without running "npm run ${required}" first`)
      }
    }
  }
  if (!foundAny) errors.push('ci.yml: no step invokes check-product-build.mjs')
  return errors
}

const PULLS_COMMITS_RE = /\/pulls\/[^'"`\s]*\/commits\b/

export function checkNoPullsCommitsEndpoint(files) {
  const errors = []
  for (const { path, content } of files) {
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue
      if (PULLS_COMMITS_RE.test(lines[i])) {
        errors.push(
          `${path}:${i + 1}: calls /pulls/.../commits which silently truncates at 250 commits; use /compare/ or paginated GraphQL instead`,
        )
      }
    }
  }
  return errors
}

// ---------------------------------------------------------------------------
// 4. Detached subprocess process-group kill hygiene
// ---------------------------------------------------------------------------

export function checkDetachedKillHygiene(files) {
  const errors = []
  for (const { path, content } of files) {
    if (!/\bdetached\s*:\s*true\b/.test(content)) continue
    const hasGroupKill = /\bprocess\.kill\s*\(\s*-/.test(content)
    if (!hasGroupKill) {
      errors.push(
        `${path}: spawns with detached: true but never kills the negative-PID process group (process.kill(-pid, ...))`,
      )
    }
    const lines = content.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.trim().startsWith('//')) continue
      if (/\bchild\.kill\s*\(/.test(line)) {
        errors.push(
          `${path}:${i + 1}: calls child.kill() on a detached process; kill the process group with process.kill(-pid, signal) instead`,
        )
      }
    }
  }
  return errors
}

// ---------------------------------------------------------------------------
// Live repo assertions + real-bug probes
// ---------------------------------------------------------------------------

describe('runner Dockerfile COPY & .dockerignore parity', () => {
  test('every app/shared file imported by app/runner/src is copied into the build stage and allowed by .dockerignore', () => {
    const externalImports = collectRunnerExternalImports(APP_DIR)
    expect(externalImports.size).toBeGreaterThan(0)
    const dockerfileText = readFileSync(join(APP_DIR, 'runner', 'Dockerfile'), 'utf8')
    const dockerignoreText = readFileSync(join(APP_DIR, 'runner', 'Dockerfile.dockerignore'), 'utf8')
    expect(checkRunnerDockerParity({ externalImports, dockerfileText, dockerignoreText })).toEqual([])
  })

  test('probe: fails loudly when a newly imported shared file is omitted from Dockerfile COPY or .dockerignore', () => {
    const externalImports = new Map([
      ['shared/protocol/index.ts', 'runner/src/switches.ts'],
      ['shared/chat-title.ts', 'runner/src/session/title.ts'],
    ])
    const dockerfileMissingCopy = `
FROM node:26-bookworm-slim AS build
WORKDIR /runner
COPY runner/src ./src
COPY shared/protocol /shared/protocol
RUN npm run build
`
    const dockerignore = '*\n!runner/src/\n!shared/\n'
    const copyErrors = checkRunnerDockerParity({
      externalImports,
      dockerfileText: dockerfileMissingCopy,
      dockerignoreText: dockerignore,
    })
    expect(copyErrors.length).toBe(1)
    expect(copyErrors[0]).toContain('shared/chat-title.ts')

    const dockerfileFull = `${dockerfileMissingCopy}COPY shared/chat-title.ts /shared/chat-title.ts\n`
    const dockerignoreMissingShared = '*\n!runner/src/\n'
    const ignoreErrors = checkRunnerDockerParity({
      externalImports,
      dockerfileText: dockerfileFull,
      dockerignoreText: dockerignoreMissingShared,
    })
    expect(ignoreErrors.length).toBe(2)
    expect(ignoreErrors[0]).toContain('Dockerfile.dockerignore')
  })
})

describe('cross-wrangler config parity', () => {
  const loadConfigs = () => ({
    product: parseJsonc(readFileSync(join(APP_DIR, 'wrangler.product.jsonc'), 'utf8')),
    test: parseJsonc(readFileSync(join(APP_DIR, 'wrangler.test.jsonc'), 'utf8')),
    eval: parseJsonc(readFileSync(join(APP_DIR, 'wrangler.eval.jsonc'), 'utf8')),
    hub: parseJsonc(readFileSync(join(APP_DIR, 'wrangler.hub.jsonc'), 'utf8')),
    hubTest: parseJsonc(readFileSync(join(APP_DIR, 'wrangler.hub.test.jsonc'), 'utf8')),
  })

  test('product, test, eval, hub, and hub.test wrangler configs stay in parity', () => {
    expect(checkWranglerParity(loadConfigs())).toEqual([])
  })

  test('probe: catches missing HUB binding, SPA not_found_handling, and missing hub strict-public flag', () => {
    const bad = loadConfigs()
    bad.test = { ...bad.test, services: bad.test.services.filter(s => s.binding !== 'HUB') }
    bad.eval = { ...bad.eval, assets: { ...bad.eval.assets, not_found_handling: 'single-page-application' } }
    bad.hubTest = { ...bad.hubTest, compatibility_flags: [] }

    const errors = checkWranglerParity(bad)
    expect(errors.some(e => e.includes('wrangler.test.jsonc') && e.includes('HUB'))).toBe(true)
    expect(errors.some(e => e.includes('wrangler.eval.jsonc') && e.includes('not_found_handling'))).toBe(true)
    expect(errors.some(e => e.includes('wrangler.hub.test.jsonc') && e.includes('global_fetch_strictly_public'))).toBe(true)
  })
})

describe('CI workflow parity and GitHub API pagination safety', () => {
  test('every CI invocation of check-product-build.mjs builds product, product-test, and product-eval first', () => {
    const ciYml = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
    expect(checkCiBuildGuardParity(ciYml)).toEqual([])
  })

  test('probe: catches a CI step calling check-product-build.mjs without building product-eval', () => {
    const broken = `
jobs:
  fast:
    steps:
      - run: npm run build:product && npm run build:product-test && node scripts/check-product-build.mjs
`
    const errors = checkCiBuildGuardParity(broken)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('build:product-eval')
  })

  test('no CI workflow or check script calls /pulls/.../commits (silently capped at 250 commits)', () => {
    const scriptFiles = walkFiles(
      join(APP_DIR, 'scripts'),
      f => /\.(?:mjs|js|ts|mts)$/.test(f) && !/\.(?:test|spec)\.[^/]+$/.test(f),
    )
    const workflowFiles = walkFiles(join(REPO_ROOT, '.github', 'workflows'), f => /\.ya?ml$/.test(f))
    const files = [...scriptFiles, ...workflowFiles].map(f => ({
      path: relPosix(REPO_ROOT, f),
      content: readFileSync(f, 'utf8'),
    }))
    expect(checkNoPullsCommitsEndpoint(files)).toEqual([])
  })

  test('probe: catches /pulls/$PR/commits API calls', () => {
    const errors = checkNoPullsCommitsEndpoint([
      {
        path: 'app/scripts/bad-gate.mjs',
        content: 'const url = `repos/${repo}/pulls/${pr}/commits?per_page=100`\n',
      },
    ])
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('250 commits')
  })
})

describe('detached subprocess process-group kill hygiene', () => {
  test('every non-test script or eval runner that spawns detached: true kills the negative-PID process group', () => {
    const files = [
      ...walkFiles(join(APP_DIR, 'scripts'), f => /\.(?:mjs|js|ts|mts)$/.test(f) && !/\.(?:test|spec)\.[^/]+$/.test(f)),
      ...walkFiles(join(APP_DIR, 'evals'), f => /\.(?:mjs|js|ts|mts)$/.test(f) && !/\.(?:test|spec)\.[^/]+$/.test(f)),
    ].map(f => ({
      path: relPosix(REPO_ROOT, f),
      content: readFileSync(f, 'utf8'),
    }))
    expect(checkDetachedKillHygiene(files)).toEqual([])
  })

  test('probe: catches detached: true killed via child.kill() instead of process.kill(-pid)', () => {
    const errors = checkDetachedKillHygiene([
      {
        path: 'app/evals/bad-runner.mjs',
        content: `
const child = spawn('wrangler dev', { shell: true, detached: true })
child.kill('SIGTERM')
`,
      },
    ])
    expect(errors.length).toBe(2)
    expect(errors.some(e => e.includes('process.kill(-pid'))).toBe(true)
    expect(errors.some(e => e.includes('child.kill()'))).toBe(true)
  })
})
