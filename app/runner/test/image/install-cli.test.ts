// The Dockerfile's runtime install step (npm ci, then a check for the Agent SDK's platform CLI), run as a script
// against a fake npm and a fake node_modules. Ways it could fail, written first: the CLI is missing and the step
// passes anyway (the image then fails later, or ships without it); the CLI is missing once and the step gives up
// without the one retry; the retry doesn't start from a clean node_modules; the CLI is there and npm runs twice; a
// second miss exits 0 or says nothing.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const DOCKERFILE = readFileSync(fileURLToPath(new URL('../../Dockerfile', import.meta.url)), 'utf8')

/** The RUN instruction that runs `npm ci --omit=dev`, as the shell sees it (Docker joins the backslash lines). */
function installScript(): string {
  const blocks = DOCKERFILE.replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((l) => l.startsWith('RUN ') && l.includes('npm ci --omit=dev'))
  if (blocks.length !== 1) throw new Error(`expected one RUN block with npm ci --omit=dev, found ${blocks.length}`)
  return blocks[0].slice('RUN '.length)
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/**
 * Runs the script in a temp folder with a fake npm. The nth `npm ci` run (1-based) writes the CLI only when
 * `installsCli(n)` says so; every run leaves a marker file so a leftover node_modules from before is detectable.
 */
function run(installsCli: (n: number) => boolean) {
  const d = mkdtempSync(join(tmpdir(), 'install-cli-'))
  dirs.push(d)
  const bin = join(d, 'bin')
  const work = join(d, 'work')
  mkdirSync(bin)
  mkdirSync(work)
  const arch = execFileSync(process.execPath, ['-p', 'process.arch'], { encoding: 'utf8' }).trim()
  const cliDir = `node_modules/@anthropic-ai/claude-agent-sdk-linux-${arch}`
  const plan = Array.from({ length: 5 }, (_, i) => (installsCli(i + 1) ? 'yes' : 'no')).join(' ')
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh
n=$(cat "${d}/calls" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${d}/calls"
if [ -e node_modules/stale ]; then echo "stale node_modules at call $n" >> "${d}/stale-seen"; fi
mkdir -p node_modules; touch node_modules/stale
set -- ${plan}; eval "want=\\$$n"
if [ "$want" = yes ]; then mkdir -p "${cliDir}"; printf '#!/bin/sh\\n' > "${cliDir}/claude"; chmod +x "${cliDir}/claude"; fi
`,
  )
  chmodSync(join(bin, 'npm'), 0o755)
  const r = spawnSync('/bin/sh', ['-c', installScript()], {
    cwd: work,
    env: { PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  })
  const calls = existsSync(join(d, 'calls')) ? Number(readFileSync(join(d, 'calls'), 'utf8')) : 0
  return { ...r, calls, staleSeen: existsSync(join(d, 'stale-seen')) }
}

describe('the runner image install step', () => {
  it('the CLI present after the first install: passes, npm ran once, no retry message', () => {
    const r = run(() => true)
    expect(r.status).toBe(0)
    expect(r.calls).toBe(1)
    expect(r.stderr).not.toMatch(/retrying/)
  })

  it('the CLI missing once, then present: passes after one retry from a clean node_modules', () => {
    const r = run((n) => n === 2)
    expect(r.status).toBe(0)
    expect(r.calls).toBe(2)
    expect(r.staleSeen).toBe(false)
    expect(r.stderr).toMatch(/retrying once/)
  })

  it('the CLI missing twice: fails loud with a clear message, after exactly two installs', () => {
    const r = run(() => false)
    expect(r.status).not.toBe(0)
    expect(r.calls).toBe(2)
    expect(r.stderr).toMatch(/still missing after the retry/)
  })

  it('an npm failure stops the step even with the CLI on disk: no retry, no pass', () => {
    const d = mkdtempSync(join(tmpdir(), 'install-cli-'))
    dirs.push(d)
    mkdirSync(join(d, 'bin'))
    const work = join(d, 'work')
    mkdirSync(work)
    const cli = 'node_modules/@anthropic-ai/claude-agent-sdk-linux-$a'
    writeFileSync(
      join(d, 'bin', 'npm'),
      `#!/bin/sh
echo x >> "${d}/calls"; a=$(node -p process.arch); mkdir -p ${cli}; printf '#!/bin/sh\\n' > ${cli}/claude; chmod +x ${cli}/claude; exit 1
`,
    )
    chmodSync(join(d, 'bin', 'npm'), 0o755)
    const r = spawnSync('/bin/sh', ['-c', installScript()], { cwd: work, env: { PATH: `${join(d, 'bin')}:${process.env.PATH}` }, encoding: 'utf8' })
    expect(r.status).not.toBe(0)
    expect(r.stderr).not.toMatch(/retrying/)
    expect(readFileSync(join(d, 'calls'), 'utf8').trim().split('\n')).toHaveLength(1)
  })
})
