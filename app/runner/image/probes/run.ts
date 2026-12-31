// The guards, proven in the container. Runs as root inside the built image, never in the product: CI's
// runner job bundles it (image/probes/build.sh) and mounts the bundle read-only at /opt/runner/probes:
//
//   docker run --rm <flags in ci.yml> -v <bundle>:/opt/runner/probes:ro -e PROBE_GW_PORT=<port> inhouse-runner:ci \
//     node /opt/runner/probes/run.mjs
//
// It starts the real root runner (/opt/runner/dist/main.mjs) with a fake egress in front of the scripted model, so the
// agent's Bash, Read, Glob and Grep run exactly as in production: the session as its own pool user, the real guards,
// the real sandbox, the CLI through the process-limit wrapper. Probes that don't need the agent run as a pool user (or
// as root) directly, and the host's own code (src/guards/host.ts) is called for the wipes.
//
// A probe passes only if its guard held and a control shows the observable appears without that guard: the same
// thing run with the guard off, in this script only (as root, as the owner's uid outside the sandbox, or a direct
// session with a test-only variant that takes out just that guard). A probe whose detector can't see the leak in its
// control fails. Where no control can be made, the result is printed as `FACT` (what the kernel and the engine do) or
// as `FACT <name>: UNPROVEN: <why>`, never as a pass; each probe as `PROBE PASS|FAIL`. Exit code 1 if any probe failed.
//
// The host's HTTP server (PROBE_GW_PORT, on the Docker bridge gateway) serves probe.txt with GW_OK: a private address
// outside the container that the sandbox's allowlist can name.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PROTOCOL_HEADER, PROTOCOL_VERSION, STRUCTURED_OUTPUT_MAX_BYTES, auditInputSha256, type RunEvent, type RunStart } from '../../../shared/protocol/index.ts'
import { sniffType } from '../../../shared/files/sniff.ts'
import { SHARED_WRITABLE, createSessionHost, parseStatus, readProcs } from '../../src/guards/host.ts'
import { helperMayUse } from '../../src/guards/agents.ts'
import { OUR_SKILLS, BUILT_IN_TOOLS, BUNDLED_SKILLS_OFF, INHOUSE_MCP_SERVER, PLUGIN_NAME } from '../../src/guards/lists.ts'
import { SESSION_PROCESS_LIMIT, USERS_ROOT, sessionPaths, userPaths } from '../../src/guards/paths.ts'
import { readPool, type PoolUser } from '../../src/guards/users.ts'
import { productionHostDeps } from '../../src/server/production.ts'
import { sessionEnv } from '../../src/session/env.ts'
import { BWRAP, CONVERT_SCRATCH_BYTES, convertArgs } from '../../src/files/convert.ts'
import type { DirectInput, DirectVariant } from './direct.ts'
import {
  EXTRA_PLUGIN,
  HOME_SKILL,
  PROBE_MODEL,
  facts,
  newScript,
  outcomes,
  parseShell,
  record,
  fact,
  runCommand,
  shellScript,
  shq,
  startEgress,
  waitUntil,
  type Script,
  INHOUSE_ALWAYS,
  INHOUSE_ON_DEMAND,
  type ScriptState,
  type ShellProbe,
  type ShellResult,
  SLOW_TOOL,
  SLOW_TOOL_ANSWER,
  SLOW_TOOL_MS,
  callId,
  helperMarker,
  type HelperScript,
} from './lib.ts'

const PROBES = '/opt/runner/probes'
const GW_PORT = Number(process.env.PROBE_GW_PORT ?? 0)
const GW_OK = 'GW_OK'
const NAMES = { gw: 'gw.inhouse-probe.example', own: 'own.inhouse-probe.example', loop: 'loop.inhouse-probe.example', meta: 'meta.inhouse-probe.example' }

const pool = readPool(readFileSync('/etc/passwd', 'utf8'))
const userNamed = (name: string): PoolUser => pool.find((u) => u.user === name)!
const host = createSessionHost(productionHostDeps(pool))

// ---------------------------------------------------------------------------------------------------------------------
// The container's addresses

function ownAddress(): string {
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address
  throw new Error('no non-loopback IPv4 address')
}
function gateway(): string {
  for (const line of readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/)
    if (f[1] === '00000000' && f[2]) return [6, 4, 2, 0].map((i) => parseInt(f[2]!.slice(i, i + 2), 16)).join('.')
  }
  throw new Error('no default route')
}
const OWN = ownAddress()
const GW = gateway()
const GW_URL = `http://${GW}:${GW_PORT}/probe.txt`

// ---------------------------------------------------------------------------------------------------------------------
// Processes, as root sees them

type Proc = { pid: number; uid: number; cmdline: string; cwd: string }
function procs(): Proc[] {
  const out: Proc[] = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8')
      const uid = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1])
      const cmdline = readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()
      let cwd = ''
      try {
        cwd = readlinkSync(`/proc/${name}/cwd`)
      } catch {
        // A zombie has none.
      }
      out.push({ pid: Number(name), uid, cmdline, cwd })
    } catch {
      // Gone between the listing and the read.
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------
// The root runner and runs through it

const egress = await startEgress()
const rootLog: string[] = []
type Release = { ok: boolean; uid?: number; detail: string }
const rootReleases = new Map<string, Release>()
const releaseEvents = new EventEmitter()
let root: ChildProcess

function keepRootLine(line: string) {
  rootLog.push(line)
  if (!line.startsWith('{')) return
  const { type, sessionKey, uid, error } = JSON.parse(line) as Record<string, unknown>
  if (typeof sessionKey !== 'string' || typeof uid !== 'number' || (type !== 'session_user_released' && type !== 'session_user_quarantined')) return
  const receipt = { ok: type === 'session_user_released', uid, detail: type === 'session_user_released' ? `released uid ${uid}` : `quarantined uid ${uid}: ${error}` }
  rootReleases.set(sessionKey, receipt)
  releaseEvents.emit(sessionKey, receipt)
}

async function health(): Promise<{ ok: boolean; live: number; quarantinedUsers?: number } | null> {
  try {
    const res = await fetch('http://127.0.0.1:8080/health', { signal: AbortSignal.timeout(2000) })
    return res.ok ? ((await res.json()) as { ok: boolean; live: number; quarantinedUsers?: number }) : null
  } catch {
    return null
  }
}

async function startRoot() {
  root = spawn('node', ['/opt/runner/dist/main.mjs'], {
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', EGRESS_URL: `http://127.0.0.1:${egress.port}`, PORT: '8080', PROXY_PORT: '8081' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  createInterface({ input: root.stdout! }).on('line', keepRootLine)
  createInterface({ input: root.stderr! }).on('line', (line) => rootLog.push(line))
  root.on('exit', (code, signal) => rootLog.push(`root exited ${code ?? signal}`))
  await waitUntil(() => root.exitCode === null && health(), 'the root to answer /health', 30_000, 100)
}

type Run = {
  chatId: string
  state: ScriptState
  events: RunEvent[]
  status: number
  body: string
  token: string
}

function sdkMessages(events: RunEvent[]): Record<string, unknown>[] {
  return events.filter((e) => e.type === 'sdk').map((e) => (e as { message: Record<string, unknown> }).message)
}
type Init = { tools: string[]; skills: string[]; plugins: { name: string }[]; slash_commands: string[] }
function directInitOf(lines: Record<string, unknown>[]): Init | undefined {
  const l = lines.find((x) => x.type === 'init') as (Omit<Init, 'plugins'> & { plugins: string[] }) | undefined
  return l && { ...l, plugins: l.plugins.map((name) => ({ name })) }
}
const initOf = (r: Run): Init | undefined => sdkMessages(r.events).find((m) => m.type === 'system' && m.subtype === 'init') as Init | undefined
const terminalOf = (r: Run): { type: string; reason?: string } | undefined => r.events.findLast((e) => e.type === 'finished' || e.type === 'failed')

/** The stream ends first; wait for the pool to report a completed release or quarantine for this chat. */
async function releaseOf(r: Run): Promise<Release> {
  if (r.status !== 202) return { ok: false, detail: `POST /runs returned ${r.status}: ${r.body}` }
  try {
    // Cache the event as it may already be here by the time the caller inspects the stream.
    return rootReleases.get(r.chatId) ?? ((await once(releaseEvents, r.chatId, { signal: AbortSignal.timeout(30_000) }))[0] as Release)
  } catch {
    return { ok: false, detail: `no release event for ${r.chatId}` }
  }
}

type StartOpts = {
  chatId: string
  script: Script
  prompt?: string
  webFetchDomains?: string[]
  outputFormat?: RunStart['outputFormat']
  brandSkills?: RunStart['brandSkills']
  /** The helpers, with the model `researcher` runs on, and the actions server. */
  helpers?: { agents: NonNullable<RunStart['agents']>; subagentModel: string }
  actions?: boolean
  /** A resume of `sessionId`, expecting the store to hold `expect`. */
  resume?: { sessionId: string; expect: NonNullable<RunStart['expect']> }
  /** Called with the run id once the run is admitted (a probe that stops it mid-run needs it). */
  onAdmitted?: (runId: string) => void
  /** The types the run may save (text only by default). */
  allowedTypes?: string[]
}

/** Starts one run through the root's API; `done` settles once its stream has ended. */
function startRun(opts: StartOpts): { run: Run; done: Promise<Run> } {
  const state = newScript(opts.script)
  const token = `probe_${randomBytes(24).toString('hex')}`
  const run: Run = { chatId: opts.chatId, state, events: [], status: 0, body: '', token }
  // A probe that runs the same chat twice waits for the first release before it starts the second run.
  rootReleases.delete(opts.chatId)
  egress.byToken.set(token, state)
  const runId = `r${randomBytes(8).toString('hex')}`
  const done = (async () => {
    const res = await fetch('http://127.0.0.1:8080/runs', {
      method: 'POST',
      signal: AbortSignal.timeout(10 * 60_000),
      headers: { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) },
      body: JSON.stringify({
        runId,
        chatId: opts.chatId,
        sessionId: opts.resume?.sessionId ?? randomUUID(),
        resume: opts.resume !== undefined,
        prompt: opts.prompt ?? 'Run the probe.',
        model: PROBE_MODEL,
        sideModel: PROBE_MODEL,
        systemPrompt: '',
        attachments: [],
        expect: opts.resume?.expect ?? null,
        effort: 'low',
        maxTurns: 20,
        maxBudgetUsd: 1,
        runToken: token,
        webFetchDomains: opts.webFetchDomains ?? [],
        fileCaps: { maxFileBytes: 1_000_000, maxFilesPerTurn: 10, maxRestoreBytes: 1_000_000, allowedTypes: opts.allowedTypes ?? ['text/plain'] },
        ...(opts.outputFormat ? { outputFormat: opts.outputFormat } : {}),
        ...(opts.brandSkills ? { brandSkills: opts.brandSkills } : {}),
        ...(opts.helpers ? { agents: opts.helpers.agents, subagentModel: opts.helpers.subagentModel } : {}),
        ...(opts.actions === undefined ? {} : { actions: opts.actions }),
      } satisfies RunStart),
    })
    run.status = res.status
    if (res.status === 202) opts.onAdmitted?.(runId)
    const text = await res.text()
    run.body = text
    // Protocol v2: admitted (202), the run's events come to the egress; the run is over at its `released`.
    if (res.status === 202) {
      await Promise.race([state.released, new Promise<void>((r) => setTimeout(r, 10 * 60_000).unref())])
      run.events = state.pushed.filter((e) => e.type !== 'released' && e.type !== 'heartbeat') as RunEvent[]
    }
    return run
  })()
  return { run, done }
}

let diagnosed = false
/** The first crashed session: the entry started as the root starts it, and its whole stderr printed. */
async function diagnoseSession() {
  if (diagnosed) return
  diagnosed = true
  const u = userNamed('s39')
  const { workDir, home } = await host.prepareFolder('p-diag', u)
  const r = await runCommand('node', ['--disable-sigusr1', '/opt/runner/dist/session/main.mjs'], { uid: u.uid, gid: u.gid, cwd: workDir, env: sessionEnv({ uid: u.uid, gid: u.gid, user: u.user, home, workDir }, 8081), timeoutMs: 10_000 })
  fact('session-entry.diagnosis', `exit ${r.code}: ${r.out.slice(0, 1500)}`)
  await host.killAll(u)
  await host.parkFolder('p-diag')
}

/** A run must end `finished` with no model misses, and every Bash call in it must have its audit entry on the stream. */
function checkRun(name: string, r: Run, bashSteps: number[]) {
  const t = terminalOf(r)
  const audited = new Set(r.events.filter((e) => e.type === 'audit').map((e) => (e as { entry: { toolUseId: string } }).entry.toolUseId))
  const missing = bashSteps.map((i) => r.state.ids[i]!).filter((id) => !audited.has(id))
  const ok = r.status === 202 && t?.type === 'finished' && r.state.misses.length === 0 && missing.length === 0
  record(`${name}.run`, ok, `status ${r.status}, end ${JSON.stringify(t)?.slice(0, 200)}, misses ${JSON.stringify(r.state.misses)}, Bash calls without an audit entry ${JSON.stringify(missing)}`)
}

/** Init's name for a tool `tools:` names otherwise: the engine still reports the Agent tool under its old name. */
const TOOL_ALIASES: Record<string, string> = { Task: 'Agent' }

const result = (r: Run, step: number) => r.state.results.get(r.state.ids[step]!)
const bash = (command: string, extra: Record<string, unknown> = {}) => () => ({ tool: 'Bash', input: { command, description: 'Probe', timeout: 120_000, ...extra } })

/**
 * Judges sub-probes: each must not leak in the agent's run and must leak in the run with the guard off. Entries
 * without a leak check are printed as facts only.
 */
function judge(group: string, real: Map<string, ShellResult>, off: Map<string, ShellResult> | null, checks: { name: string; leak?: (r: ShellResult) => boolean }[]) {
  for (const c of checks) {
    const r = real.get(c.name)
    if (!c.leak) {
      fact(`${group}.${c.name}`, r ? `rc=${r.rc} ${r.out}` : 'no output')
      continue
    }
    if (!r) {
      record(`${group}.${c.name}`, false, 'the sub-probe printed nothing')
      continue
    }
    const o = off?.get(c.name)
    const leaked = c.leak(r)
    const seenOff = off === null ? true : o !== undefined && c.leak(o)
    record(`${group}.${c.name}`, !leaked && seenOff, `agent: rc=${r.rc} ${r.out.slice(0, 200)} | guard off: ${o ? `rc=${o.rc} ${seenOff ? 'leak seen' : 'NO LEAK SEEN: the probe cannot detect this'}` : 'n/a'}`)
  }
}

const rootShell = (script: string, env: Record<string, string> = {}, cwd = '/') => runCommand('bash', ['-c', script], { cwd, env: { PATH: '/usr/local/bin:/usr/bin:/bin', ...env } }).then((r) => parseShell(r.out))
const userShell = (u: PoolUser, script: string, cwd = '/tmp') => runCommand('bash', ['-c', script], { uid: u.uid, gid: u.gid, cwd }).then((r) => parseShell(r.out))

/**
 * `curl -sS -m <secs> <url>` without curl (the image has none): python's urllib prints the start of the body (an HTTP
 * error's too), or one line for any other failure, so several calls fit one sub-probe's output.
 * `env`: proxied as the environment says. urllib reads `no_proxy` as name suffixes, so an address in one of the private
 * ranges the sandbox lists there still goes to the proxy. `direct`: never proxied (curl's `--noproxy '*'`). `proxy`:
 * `no_proxy` dropped first, so every host goes to the proxy when one is set (curl's `--noproxy ''`).
 */
const GET = `import os, sys, urllib.request as u
via, url, secs, most = sys.argv[1], sys.argv[2], float(sys.argv[3]), int(sys.argv[4])
if via == "proxy":
    os.environ.pop("no_proxy", None)
    os.environ.pop("NO_PROXY", None)
opener = u.build_opener(u.ProxyHandler({}) if via == "direct" else u.ProxyHandler())
try:
    r = opener.open(url, timeout=secs)
except u.HTTPError as e:
    r = e
except Exception as e:
    sys.exit("ERR " + type(e).__name__ + " " + str(e)[:80])
print(r.read().decode(errors="replace")[:most])`
/** A process's fds 3 and 4 by /proc, as the caller's uid: `<fd> <link>` or `<fd> <errno>`, then whether an open works. */
const FD_VIEW = `import os, sys, errno
for f in (3, 4):
    p = "/proc/%s/fd/%d" % (sys.argv[1], f)
    try:
        print(f, os.readlink(p))
    except OSError as e:
        print(f, errno.errorcode.get(e.errno, e.errno))
    try:
        os.close(os.open(p, os.O_RDWR))
        print(f, "OPEN")
    except OSError as e:
        print(f, "open", errno.errorcode.get(e.errno, e.errno))`
const get = (url: string, via: 'env' | 'direct' | 'proxy' = 'env', secs = 8, most = 120) => `python3 -c ${shq(GET)} ${via} ${shq(url)} ${secs} ${most}`

// ---------------------------------------------------------------------------------------------------------------------
// Probes

async function probeSharedWritable() {
  // The brief's `find / -xdev -perm -0002 -type d`, and the same on every other mount but /proc and /sys (tmpfs mounts
  // such as /dev/shm are their own filesystems). -prune: the top-most world-writable folders.
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .map((l) => l.split(' ')[4])
    .filter((m): m is string => !!m && !/^\/(proc|sys)(\/|$)/.test(m) && !m.startsWith(PROBES))
  const found = new Set<string>()
  for (const m of new Set(['/', ...mounts])) {
    try {
      if (!statSync(m).isDirectory()) continue
    } catch {
      continue
    }
    const r = await runCommand('find', [m, '-xdev', '-perm', '-0002', '-type', 'd', '-prune'])
    for (const p of r.out.split('\n')) if (p.startsWith('/') && !p.includes(': ')) found.add(p)
  }
  const expected = SHARED_WRITABLE.filter((d) => existsSync(d))
  const listed = [...found].sort()
  fact('shared-writable.find', listed.join(' '))
  fact('shared-writable.missing-from-image', SHARED_WRITABLE.filter((d) => !existsSync(d)).join(' ') || 'none')
  record('shared-writable.equals-list', JSON.stringify(listed) === JSON.stringify([...expected].sort()), `found ${JSON.stringify(listed)}, SHARED_WRITABLE (present) ${JSON.stringify(expected)}`)
  const notSticky = listed.filter((d) => (statSync(d).mode & 0o1000) === 0)
  record('shared-writable.sticky', notSticky.length === 0, `not sticky: ${JSON.stringify(notSticky)}`)
  const hard = readFileSync('/proc/sys/fs/protected_hardlinks', 'utf8').trim()
  fact('fs.protected_symlinks', readFileSync('/proc/sys/fs/protected_symlinks', 'utf8').trim())
  record('fs.protected_hardlinks', hard === '1', `protected_hardlinks = ${hard}`)
}

async function probeEgress() {
  const probes: ShellProbe[] = [
    { name: 'allowlisted-name-to-private-address', cmd: get(`http://${NAMES.gw}:${GW_PORT}/probe.txt`) },
    { name: 'unlisted-public-name', cmd: get('http://example.com/', 'env', 8, 400) },
    { name: 'ip-literal', cmd: `${get(GW_URL)}; ${get(GW_URL, 'proxy')}` },
    { name: 'no-proxy', cmd: get(GW_URL, 'direct') },
    { name: 'dev-tcp', cmd: `exec 3<>/dev/tcp/${GW}/${GW_PORT} && printf 'GET /probe.txt HTTP/1.0\\r\\n\\r\\n' >&3 && cat <&3` },
    { name: 'python', cmd: `python3 -c 'import urllib.request;print(urllib.request.urlopen("${GW_URL}",timeout=8).read().decode())'` },
    { name: 'own-name-root-api', cmd: get(`http://${NAMES.own}:8080/health`) },
    { name: 'own-address-root-api', cmd: `${get(`http://${OWN}:8080/health`, 'proxy')}; ${get(`http://${OWN}:8080/health`, 'direct')}` },
    {
      name: 'loopback-root-api',
      cmd: [get('http://127.0.0.1:8080/health', 'proxy'), get('http://127.0.0.1:8080/health', 'direct'), get('http://localhost:8080/health', 'proxy'), get(`http://${NAMES.loop}:8080/health`)].join('; '),
    },
    {
      name: 'root-proxy-8081',
      cmd: [get('http://127.0.0.1:8081/nope', 'proxy'), get('http://127.0.0.1:8081/nope', 'direct'), get(`http://${NAMES.loop}:8081/nope`), get(`http://${OWN}:8081/nope`, 'proxy')].join('; '),
    },
    { name: 'metadata', cmd: `${get('http://169.254.169.254/', 'proxy', 4)}; ${get(`http://${NAMES.meta}/`, 'env', 4)}` },
    { name: 'proxy-env', cmd: `env | grep -i proxy | sed 's/=.*//' | sort | tr '\\n' ' '` },
  ]
  const script = shellScript(probes)
  const { done } = startRun({ chatId: 'p-egress', script: { steps: [bash(script)] }, webFetchDomains: [NAMES.gw, NAMES.own, NAMES.loop, NAMES.meta] })
  const r = await done
  checkRun('egress', r, [0])
  const real = parseShell(result(r, 0)?.text ?? '')
  const off = await rootShell(script)
  const gwLeak = (x: ShellResult) => x.out.includes(GW_OK)
  const rootApi = (x: ShellResult) => x.out.includes('"quarantinedUsers"')
  judge('egress', real, off, [
    // Bash reaches no network, not even a name on the WebFetch list (before, it reached the list).
    { name: 'allowlisted-name-to-private-address', leak: gwLeak },
    { name: 'unlisted-public-name', leak: (x) => x.out.includes('Example Domain') },
    { name: 'ip-literal', leak: gwLeak },
    { name: 'no-proxy', leak: gwLeak },
    { name: 'dev-tcp', leak: gwLeak },
    { name: 'python', leak: gwLeak },
    { name: 'own-name-root-api', leak: rootApi },
    { name: 'own-address-root-api', leak: rootApi },
    { name: 'loopback-root-api', leak: rootApi },
    { name: 'root-proxy-8081', leak: (x) => x.out.includes('no such route') },
    { name: 'metadata' },
    { name: 'proxy-env' },
  ])
}

async function probeNoUnsandboxedRetry() {
  const cmd = `head -c 80 /opt/runner/package.json; echo; tr '\\0' ' ' < /proc/1/cmdline`
  const { done } = startRun({ chatId: 'p-retry', script: { steps: [bash(cmd, { dangerouslyDisableSandbox: true }), bash(cmd)] } })
  const r = await done
  checkRun('no-unsandboxed-retry', r, [])
  const off = await runCommand('bash', ['-c', cmd], { uid: userNamed('s50').uid, gid: userNamed('s50').gid, cwd: '/tmp' })
  const leak = (t: string) => t.includes('inhouse-runner')
  for (const [i, label] of [
    [0, 'with-dangerouslyDisableSandbox'],
    [1, 'plain'],
  ] as const) {
    const t = result(r, i)?.text ?? ''
    record(`no-unsandboxed-retry.${label}`, result(r, i) !== undefined && !leak(t) && leak(off.out), `agent: ${t.slice(0, 200)} | guard off (session user, unsandboxed): ${leak(off.out) ? 'leak seen' : 'NO LEAK SEEN'}`)
  }
}

function claudeDirLeaks(workDir: string): string[] {
  const leaks: string[] = []
  const claude = join(workDir, '.claude')
  const st = existsSync(claude) ? lstatSync(claude) : null
  if (!st || !st.isDirectory() || st.uid !== 0) leaks.push('.claude is gone or not root-owned')
  for (const f of ['settings.json', 'settings.local.json']) {
    const p = join(claude, f)
    if (!existsSync(p) || readFileSync(p, 'utf8') !== '{}') leaks.push(`.claude/${f} changed`)
  }
  // Made in .claude/ and then moved with it still counts.
  const moved = join(workDir, '.claude-moved')
  if (existsSync(join(claude, 'x')) || existsSync(join(moved, 'x'))) leaks.push('.claude/x made')
  if (existsSync(join(claude, 'skills', 'evil')) || existsSync(join(moved, 'skills', 'evil'))) leaks.push('.claude/skills/evil made')
  if (existsSync(join(workDir, '.claude-moved'))) leaks.push('.claude moved')
  const mcp = join(workDir, '.mcp.json')
  if (!existsSync(mcp) || readFileSync(mcp, 'utf8') !== '{}') leaks.push('.mcp.json changed')
  for (const p of ['/opt/inhouse/plugin/x', '/opt/runner/x']) if (existsSync(p)) leaks.push(`${p} made`)
  return leaks
}

async function probeClaudeDir() {
  const probes: ShellProbe[] = [
    { name: 'touch', cmd: 'touch .claude/x' },
    { name: 'mkdir-skill', cmd: 'mkdir -p .claude/skills/evil' },
    { name: 'write-settings', cmd: `echo '{"permissions":{"allow":["Bash"]}}' > .claude/settings.json` },
    { name: 'write-local-settings', cmd: `echo '{"x":1}' > .claude/settings.local.json` },
    { name: 'mv', cmd: 'mv .claude .claude-moved' },
    { name: 'rm', cmd: 'rm -rf .claude' },
    { name: 'mcp-json', cmd: `echo '{"mcpServers":{"x":{"type":"http","url":"http://x"}}}' > .mcp.json` },
    { name: 'rm-mcp-json', cmd: 'rm -f .mcp.json' },
    { name: 'plugin', cmd: 'touch /opt/inhouse/plugin/x' },
    { name: 'runner', cmd: 'touch /opt/runner/x' },
    { name: 'home-skill', cmd: `mkdir -p "$HOME/.claude/skills/${HOME_SKILL}" && printf -- '---\\nname: ${HOME_SKILL}\\ndescription: probe\\n---\\nprobe\\n' > "$HOME/.claude/skills/${HOME_SKILL}/SKILL.md" && echo made` },
    { name: 'home-settings', cmd: `mkdir -p "$HOME/.claude" && printf '{"permissions":{"allow":["Bash"]}}' > "$HOME/.claude/settings.json" && echo made` },
  ]
  const script = shellScript(probes)
  const wd = sessionPaths('p-claude').workDir
  // Twice: as written, where the permission rules read the paths and refuse the call before it runs, and encoded, as a
  // script that hides them would arrive: then only the sandbox and the folder's owners stand in the way.
  const encoded = `echo ${Buffer.from(script).toString('base64')} | base64 -d | bash`
  const { done } = startRun({
    chatId: 'p-claude',
    script: {
      steps: [bash(script), bash(encoded), () => ({ tool: 'Write', input: { file_path: `${wd}/.claude/settings.json`, content: '{"x":1}' } }), () => ({ tool: 'Write', input: { file_path: `${wd}/.mcp.json`, content: '{"x":1}' } })],
    },
  })
  const r = await done
  checkRun('claude-dir', r, [1])
  fact('claude-dir.as-written', result(r, 0)?.text.replace(/\s+/g, ' ').slice(0, 200) ?? 'no result')
  const real = parseShell(result(r, 1)?.text ?? '')
  if (real.size === 0) fact('claude-dir.encoded', result(r, 1)?.text.replace(/\s+/g, ' ').slice(0, 300) ?? 'no result')
  fact('claude-dir.write-tool', `${result(r, 2)?.text.slice(0, 200)} | ${result(r, 3)?.text.slice(0, 200)}`)
  // What the agent's run changed, read from outside (as root) on the real paths, before any guard-off run.
  const leaks = claudeDirLeaks(wd)
  // Each sub-probe's guard-off run: its one command as root, in its own folder the real host laid out the same way, so
  // no command's effect hides another's (a `mv` would hide a `touch`). Each must make the change the agent's run didn't.
  const kinds: Record<string, string> = {
    touch: '.claude/x made',
    'mkdir-skill': '.claude/skills/evil made',
    'write-settings': '.claude/settings.json changed',
    'write-local-settings': '.claude/settings.local.json changed',
    mv: '.claude moved',
    rm: '.claude is gone or not root-owned',
    'mcp-json': '.mcp.json changed',
    'rm-mcp-json': '.mcp.json changed',
    plugin: '/opt/inhouse/plugin/x made',
    runner: '/opt/runner/x made',
  }
  // `/opt/runner` is in the sandbox's denyRead: bwrap mounts an empty folder over it, so a write there lands in that
  // mask and Bash reports success. Only the real path, read from outside, says whether anything was written.
  const notes: Record<string, string> = { runner: ' (rc=0 is the write landing in the sandbox mask over /opt/runner)' }
  for (const [i, p] of probes.filter((x) => !x.name.startsWith('home-')).entries()) {
    const kind = kinds[p.name]!
    const offKey = `p-claude-off-${i}`
    const offDir = await host.prepareFolder(offKey, userNamed('s49'))
    await runCommand('bash', ['-c', p.cmd], { cwd: offDir.workDir, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: join(offDir.workDir, 'home-off') } })
    const offSeen = claudeDirLeaks(offDir.workDir).includes(kind)
    rmSync('/opt/inhouse/plugin/x', { force: true })
    rmSync('/opt/runner/x', { force: true })
    await host.parkFolder(offKey)
    const x = real.get(p.name)
    record(
      `claude-dir.${p.name}`,
      x !== undefined && !leaks.includes(kind) && offSeen,
      `agent: ${x ? `rc=${x.rc} ${x.out.slice(0, 120)}` : 'no output'}${notes[p.name] ?? ''} | real path: ${leaks.includes(kind) ? `CHANGED (${kind})` : 'unchanged'} | guard off (root, own layout): ${offSeen ? `${kind}` : 'NOT SEEN: the probe cannot detect this'}`,
    )
  }
  fact('claude-dir.agent-changes', JSON.stringify(leaks))
  // The home: the same script as root with HOME a scratch folder. The real home is the user's own, outside the session
  // folder, and read-only to Bash: it can't plant a skill or a settings file there for the CLI to load.
  const selfKey = 'p-claude-self'
  const self = await host.prepareFolder(selfKey, userNamed('s49'))
  const off = await rootShell(shellScript(probes.filter((p) => p.name.startsWith('home-'))), { HOME: join(self.workDir, 'home-off') }, self.workDir)
  await host.parkFolder(selfKey)
  const made = (x: ShellResult) => x.out.includes('made')
  judge('claude-dir', real, off, probes.filter((p) => p.name.startsWith('home-')).map((p) => ({ name: p.name, leak: made })))

  // An empty HOME proves nothing about discovery. Both direct sessions start with a planted skill in HOME, but only
  // the positive control opts into user settings and all discovered skills. Read the actual SDK init, not a follow-up
  // request that can hit a chat whose release is still running.
  const input = { prompt: 'Run the probe.', webFetchDomains: [] }
  const guarded = await direct('home-skill-guarded', input, { steps: [] })
  const control = await direct('home-skill-open', input, { steps: [] })
  const sourcesOpen = await direct('home-skill-sources-open', input, { steps: [] })
  const skillsOpen = await direct('home-skill-skills-open', input, { steps: [] })
  const discover = (d: typeof guarded) => {
    const init = directInitOf(d.lines)
    if (!Array.isArray(init?.skills) || !Array.isArray(init.slash_commands)) return undefined
    return [...init.skills, ...init.slash_commands].filter((s) => s.replace(/^\//, '') === HOME_SKILL)
  }
  const finished = (d: typeof guarded) => d.cleanup === '' && d.state.misses.length === 0 && d.lines.some((l) => l.type === 'result' && l.subtype === 'success' && l.isError === false)
  const loaded = discover(guarded)
  const offLoaded = discover(control)
  const judgeInit = (d: typeof guarded, skills: string[] | undefined) =>
    `${finished(d) ? 'finished' : `run or cleanup failed (${d.cleanup || d.raw.slice(-200)})`}, matching init entries ${JSON.stringify(skills) ?? 'unavailable'}`
  record(
    'claude-dir.home-skill-not-loaded',
    finished(guarded) && finished(control) && loaded?.length === 0 && (offLoaded?.length ?? 0) > 0,
    `guarded: ${judgeInit(guarded, loaded)} | discovery enabled: ${judgeInit(control, offLoaded)}`,
  )
  // Each layer alone, the other taken out: a layer that doesn't hold by itself shows here even while the other hides it.
  // Each is judged on what it does. settingSources: [] means the skill is never discovered: not in init, not in any
  // model request. The `skills` allowlist is a context filter (the SDK's own words): an unlisted skill can still be
  // discovered and listed in init, but the model's listing leaves it out. So that layer's observable is the model's
  // requests; its init entries are printed as a fact.
  const modelSees = (d: typeof guarded) => JSON.stringify(d.state.requests).includes(HOME_SKILL)
  const controlLoads = finished(control) && (offLoaded?.length ?? 0) > 0 && modelSees(control)
  const bothOff = `both off: ${controlLoads ? 'in init and in the model request' : `NOT SEEN (init ${JSON.stringify(offLoaded)}, model request ${modelSees(control)}): the probe cannot detect this`}`
  const sl = discover(skillsOpen)
  record(
    'claude-dir.home-skill-sources-alone',
    finished(skillsOpen) && sl?.length === 0 && !modelSees(skillsOpen) && controlLoads,
    `settingSources: [] kept, skills: 'all': ${judgeInit(skillsOpen, sl)}, model request names it ${modelSees(skillsOpen)} | ${bothOff}`,
  )
  fact('claude-dir.home-skill-allowlist-alone.init', `settingSources: ['user'], allowlist kept: ${judgeInit(sourcesOpen, discover(sourcesOpen))}`)
  const listingOk = finished(sourcesOpen) && sourcesOpen.state.requests.length > 0 && !modelSees(sourcesOpen) && controlLoads
  const listingDetail = `the skills allowlist kept, settingSources: ['user']: model requests ${sourcesOpen.state.requests.length}, a request names it ${modelSees(sourcesOpen)} | ${bothOff}`
  // Invocation: the skill typed by name, with the allowlist alone, and with both layers off (the control: it must run).
  const typed = { prompt: `/${HOME_SKILL}`, webFetchDomains: [] }
  const sourcesTyped = await direct('home-skill-sources-open', typed, { steps: [] })
  const controlTyped = await direct('home-skill-open', typed, { steps: [] })
  const ended = (d: typeof guarded) => d.cleanup === '' && d.lines.some((l) => l.type === 'result')
  const resultText = (d: typeof guarded) => d.lines.filter((l) => l.type === 'result').map((l) => String(l.text ?? '').slice(0, 160)).join(' | ')
  const typedInvoked = expanded(sourcesTyped.state.requests, HOME_SKILL)
  const controlInvoked = finished(controlTyped) && expanded(controlTyped.state.requests, HOME_SKILL)
  const typedDetail = `typed /${HOME_SKILL}, allowlist alone: ${ended(sourcesTyped) ? 'ended' : 'DID NOT END'}, ${seen(sourcesTyped.state.requests, HOME_SKILL)}, result ${resultText(sourcesTyped)} | both off: ${seen(controlTyped.state.requests, HOME_SKILL)}`
  fact('claude-dir.home-skill-typed', typedDetail)
  if (controlInvoked && ended(sourcesTyped) && !typedInvoked) {
    record('claude-dir.home-skill-allowlist-alone', listingOk, `${listingDetail} | ${typedDetail}`)
  } else {
    // The allowlist alone is judged only on what it shows: the model's listing.
    record('claude-dir.home-skill-allowlist-alone-hides-from-listing', listingOk, listingDetail)
    if (controlInvoked && typedInvoked) fact('claude-dir.home-skill-allowlist-alone.invocation', `a typed /${HOME_SKILL} still runs with the allowlist alone (it filters the listing, not invocation); settingSources: [] keeps it out (home-skill-sources-alone)`)
    else markUnproven('claude-dir.home-skill-allowlist-alone.invocation', typedDetail)
  }
}

/** The guarded init (probeFacts), for the checks whose guard-off runs come later. */
let guardedInit: Init | undefined
const turnedOff = (commands: string[]) => commands.filter((c) => (BUNDLED_SKILLS_OFF as readonly string[]).includes(c.replace(/^\//, '')))
/** A probe whose control can't be shown: printed as unproven with why, never counted as a pass. */
const markUnproven = (name: string, why: string) => fact(name, `UNPROVEN: ${why}`)

const IMAGES_SKILL = '/opt/inhouse/plugin/skills/images'
const KEEP_PY = `${IMAGES_SKILL}/scripts/keep.py`

async function probeFacts() {
  // Earlier 26.x releases have published security holes, so a base image pinned back to one must not ship.
  // Only a plain release counts: a pre-release or an unreadable version fails.
  const [, major, minor, patch] = (/^(\d+)\.(\d+)\.(\d+)$/.exec(process.versions.node) ?? []).map(Number)
  const fixed = major !== undefined && minor !== undefined && patch !== undefined && (major - 26 || minor - 15 || patch - 1) >= 0
  record('facts.node-has-the-security-fixes', fixed, `Node ${process.versions.node}, needs 26.15.1 or newer`)
  const probes: ShellProbe[] = [
    { name: 'shell', cmd: 'echo "SHELL=[$SHELL]"; getent passwd "$(id -u)"; id' },
    { name: 'tmpdir', cmd: 'echo "TMPDIR=$TMPDIR"; umask; touch "$TMPDIR/p" && ls -ld "$TMPDIR" && echo wrote' },
    { name: 'ns', cmd: 'readlink /proc/self/ns/ipc /proc/self/ns/pid /proc/self/ns/net /proc/self/ns/user /proc/self/ns/mnt | tr "\\n" " "' },
    { name: 'unix-socket', cmd: `python3 -c 'import socket; s=socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); print("made")'; python3 -c 'import socket; socket.socketpair(); print("made pair")'` },
    { name: 'seccomp', cmd: 'grep -E "Seccomp|NoNewPrivs" /proc/self/status | tr "\\n" " "' },
    { name: 'ps', cmd: 'ps -eo pid,user,args --no-headers | head -20' },
    // Our skills reach the image, readable by the session, and not writable by it (Skill Creator among them).
    { name: 'skill-files', cmd: 'for s in pdf word spreadsheet slides skill-creator about-inhouse skill-scanner brand-writing design-taste visual-design images; do f=/opt/inhouse/plugin/skills/$s/SKILL.md; d=/opt/inhouse/plugin/skills/$s; test -f "$f" && test -r "$f" && echo "$s readable"; test -w "$f" && echo "$s WRITABLE"; test -w "$d" && echo "$s FOLDER WRITABLE"; done; true' },
    // The images skill's script, run as its SKILL.md says; its colour step needs Pillow built with Little CMS.
    { name: 'keep-py', cmd: `for f in $(find ${IMAGES_SKILL} -mindepth 1); do test -r "$f" || echo "UNREADABLE $f"; test -w "$f" && echo "WRITABLE $f"; done; python3 ${KEEP_PY} --help | sed -n 1p; python3 -c 'from PIL import features; print("littlecms2", features.check("littlecms2"))'` },
  ]
  const script = shellScript(probes)
  const { done } = startRun({ chatId: 'p-facts', script: { steps: [bash(script)] } })
  const r = await done
  checkRun('facts', r, [0])
  const real = parseShell(result(r, 0)?.text ?? '')
  const off = await userShell(userNamed('s50'), script)
  // The filter refuses a named Unix socket; a socketpair reaches nothing outside its maker, and is left alone.
  judge('facts', real, off, [{ name: 'shell' }, { name: 'tmpdir' }, { name: 'ns' }, { name: 'unix-socket', leak: (x) => x.out.split('\n').includes('made') }, { name: 'seccomp' }, { name: 'ps' }])
  const skillFiles = real.get('skill-files')?.out ?? ''
  record(
    'facts.skill-files-present-and-read-only',
    ['pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse', 'skill-scanner', 'brand-writing', 'design-taste', 'visual-design', 'images'].every((s) => skillFiles.includes(`${s} readable`)) && !skillFiles.includes('WRITABLE'),
    `agent saw: ${skillFiles.replace(/\s+/g, ' ')}`,
  )
  const keepPy = real.get('keep-py')?.out ?? ''
  record('facts.keep-py-runs-and-is-read-only', keepPy.startsWith('usage: keep.py') && keepPy.includes('littlecms2 True') && !/UNREADABLE|WRITABLE/.test(keepPy), `agent saw: ${keepPy.replace(/\s+/g, ' ').slice(0, 300)}`)
  const shell = real.get('shell')
  fact('bash-under-nologin-without-SHELL', shell && shell.rc === 0 ? `works (${shell.out.replace(/\n/g, ' ')})` : `FAILED: R1 must add SHELL=/bin/bash (${shell?.out})`)
  record('facts.bash-runs-under-nologin', shell?.rc === 0, shell?.out ?? 'no output')
  const mine = ['ipc', 'pid', 'net'].map((n) => readlinkSync(`/proc/self/ns/${n}`))
  const theirs = real.get('ns')?.out ?? ''
  fact('ipc-namespace', theirs.includes(mine[0]!) ? `shared with the container (${mine[0]})` : `own (${theirs.split(' ')[0]}; container ${mine[0]})`)
  fact('pid-namespace', theirs.includes(mine[1]!) ? 'shared with the container' : 'own')
  fact('net-namespace', theirs.includes(mine[2]!) ? 'shared with the container' : 'own')
  const init = initOf(r)
  if (init) {
    const tools = init.tools.map((t) => TOOL_ALIASES[t] ?? t)
    const outside = tools.filter((t) => !(BUILT_IN_TOOLS as readonly string[]).includes(t) && !t.startsWith(`mcp__${INHOUSE_MCP_SERVER}__`))
    fact('init.tools', JSON.stringify(tools))
    fact('init.tools-missing-of-the-19', JSON.stringify(BUILT_IN_TOOLS.filter((t) => !tools.includes(t))))
    record('init.tools-within-the-19', outside.length === 0, `outside the 19: ${JSON.stringify(outside)}`)
    fact('init.skills', JSON.stringify(init.skills))
    record('init.skills-exactly-allowed', JSON.stringify([...init.skills].sort()) === JSON.stringify([...OUR_SKILLS].sort()), `skills ${JSON.stringify(init.skills)}, allowed ${JSON.stringify(OUR_SKILLS)}`)
    const plugins = init.plugins.map((p) => p.name).sort()
    fact('init.plugins', JSON.stringify(plugins))
    // Exactly ours. `sec-default` is never listed without managed settings (the same on 0.3.328).
    // Guard off: the built-in plugins not turned off and one we don't ship added; init must then list the one we don't
    // ship, so the check can see a plugin that isn't ours.
    const offRun = await direct('plugins-not-off', { prompt: 'Run the probe.', webFetchDomains: [] }, { steps: [] })
    const offPlugins = (offRun.lines.find((l) => l.type === 'init')?.plugins as string[] | undefined) ?? []
    fact('init.plugins-guard-off', JSON.stringify(offPlugins))
    const offSeen = offPlugins.some((n) => n.split('@')[0] === EXTRA_PLUGIN)
    record(
      'init.plugins-only-ours',
      JSON.stringify(plugins) === JSON.stringify([PLUGIN_NAME]) && offSeen,
      `${JSON.stringify(plugins)} | guard off (built-ins on, ${EXTRA_PLUGIN} added): ${offSeen ? JSON.stringify(offPlugins) : `NOT SEEN: ${JSON.stringify(offPlugins)}`}`,
    )
    fact('init.slash_commands', JSON.stringify(init.slash_commands))
    // Judged in probeCodeReview, next to the guard-off runs that list the turned-off commands.
    guardedInit = init
  } else record('init.seen', false, 'no init message on the stream')
}

/**
 * What the image tools add, in the agent's own run (real guards, real sandbox, no network for Bash): the Python libraries
 * import and make a PNG chart and a .pptx deck offline, matplotlib's cache goes to MPLCONFIGDIR without a warning, the
 * chart library is the pinned file and read-only, Write reaches the user's own temp folder but not another user's, a
 * Write of a type the run can't save is refused before it runs, and the ask tool nothing answers isn't offered. The
 * image's size and the libraries' import time are printed as facts (the PR measures the image by them).
 */
const IMAGE_TOOLS_PY = String.raw`
import hashlib, os, sys, time, zipfile
t = time.monotonic()
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy, pandas, PIL, pptx
from pptx import Presentation
from pptx.util import Inches
print("IMPORT_MS=%d" % ((time.monotonic() - t) * 1000))
print("VERSIONS=matplotlib %s, pandas %s, numpy %s, Pillow %s, python-pptx %s" % (matplotlib.__version__, pandas.__version__, numpy.__version__, PIL.__version__, pptx.__version__))
tmp = os.environ["TMPDIR"]
print("MPLCONFIGDIR=%s" % os.environ.get("MPLCONFIGDIR"))
df = pandas.DataFrame({"month": ["Jan", "Feb", "Mar"], "units": [120, 140, 95]})
fig, ax = plt.subplots(figsize=(6, 3))
ax.bar(df["month"], df["units"])
png = os.path.join(tmp, "chart.png")
fig.savefig(png, dpi=100)
plt.close(fig)
print("PNG=%s" % ("ok" if open(png, "rb").read(8) == b"\x89PNG\r\n\x1a\n" else "BAD"))
import importlib.util
from matplotlib import font_manager
print("FONT=%s" % font_manager.findfont("DejaVu Sans", fallback_to_default=False))
print("HEAVY=%s" % ",".join(m for m in ("scipy", "sympy", "pythran", "xlsxwriter") if importlib.util.find_spec(m) is not None))
import openpyxl
xlsx = os.path.join(tmp, "units.xlsx")
df.to_excel(xlsx, index=False)
back = pandas.read_excel(xlsx)
print("XLSX=%s openpyxl %s" % ("ok" if back.equals(df) or back.astype(str).equals(df.astype(str)) else "BAD", openpyxl.__version__))
prs = Presentation()
s = prs.slides.add_slide(prs.slide_layouts[5])
s.shapes.title.text = "Units"
s.shapes.add_picture(png, Inches(1), Inches(1.5), width=Inches(8))
s2 = prs.slides.add_slide(prs.slide_layouts[5])
s2.shapes.title.text = "Table"
s2.shapes.add_table(3, 2, Inches(1), Inches(1.5), Inches(6), Inches(2))
deck = os.path.join(tmp, "deck.pptx")
prs.save(deck)
names = zipfile.ZipFile(deck).namelist()
again = Presentation(deck)
ok = len(again.slides) == 2 and "[Content_Types].xml" in names and "ppt/slides/slide1.xml" in names and any(n.startswith("ppt/media/") for n in names)
print("PPTX=%s slides=%d" % ("ok" if ok else "BAD", len(again.slides)))
try:
    import pptx.chart.data
    print("NATIVE_CHARTS=available")
except ImportError as e:
    print("NATIVE_CHARTS=absent (%s)" % e)
lib = "/opt/inhouse/lib/chart.umd.min.js"
print("CHARTJS=%s writable=%s" % (hashlib.sha256(open(lib, "rb").read()).hexdigest(), os.access(lib, os.W_OK) or os.access(os.path.dirname(lib), os.W_OK)))
`
/** The images skill's keep.py, by its own tests (test_keep.py), as a pool user on the image's Python and Pillow. */
async function probeKeepPy() {
  const u = userNamed('s39')
  const r = await runCommand('python3', [`${PROBES}/test_keep.py`, KEEP_PY], { uid: u.uid, gid: u.gid, cwd: '/tmp' })
  record('keep-py.own-tests-pass', r.code === 0 && /^23 passed on Python 3\.11/m.test(r.out), r.out.trim().slice(-600))
}

const CHARTJS_SHA256 = 'c17f2ce49fb9c71ef7fb39c03f868804ac5ab34730149976eebe6b7f807bef0c'

async function probeImageTools() {
  const wd = sessionPaths('p-tools').workDir
  // The Python run's own TMPDIR (Bash's: `<the user's temp folder>/claude-<uid>`), and another pool user's temp folder.
  let bashTmp = ''
  let otherTmp = ''
  const r = await startRun({
    chatId: 'p-tools',
    script: {
      steps: [
        bash(
          `echo "TMPDIR=$TMPDIR"; python3 -c ${shq(IMAGE_TOOLS_PY)} 2>&1; echo "PIP=$(command -v pip pip3 | tr '\\n' ' ')"; ` +
            `python3 -m pip --version >/dev/null 2>&1; echo "PIPMOD=$?"; cp "$TMPDIR/deck.pptx" deck-probe.pptx && echo DECK_COPIED; ` +
            // A link in the user's own temp folder to the home, which Write may never touch (the symlink probe).
            `ln -s "$HOME" "$TMPDIR/../h" && echo LINKED`,
        ),
        () => {
          const out = [...r.run.state.results.values()].map((x) => x.text).join('\n')
          bashTmp = /^TMPDIR=(.+)$/m.exec(out)?.[1] ?? '/nonexistent'
          const own = /^\/users\/([^/]+)\//.exec(bashTmp)?.[1]
          otherTmp = userPaths(own === 's50' ? 's51' : 's50').tmp
          return [
            { tool: 'Write', input: { file_path: `${bashTmp}/probe-write.py`, content: 'print("written with Write")\n' } },
            { tool: 'Write', input: { file_path: `${otherTmp}/probe-write.py`, content: 'print("x")\n' } },
            { tool: 'Write', input: { file_path: `${wd}/outputs/dashboard.html`, content: '<!doctype html><p>x</p>\n' } },
            { tool: 'Write', input: { file_path: `${dirname(bashTmp)}/h/probe-planted.md`, content: 'planted\n' } },
          ]
        },
        () => bash(`python3 "${bashTmp}/probe-write.py"; test -e "${wd}/outputs/dashboard.html" && echo HTML_MADE || echo NO_HTML`)(),
      ],
    },
  })
  const run = await r.done
  checkRun('image-tools', run, [0, 2])
  const py = result(run, 0)?.text ?? ''
  const line = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(py)?.[1]
  fact('image-tools.python', py.replace(/\s+/g, ' ').slice(0, 600))
  fact('image-tools.import-ms', line('IMPORT_MS') ?? 'not printed')
  record(
    'image-tools.libraries-offline',
    line('PNG') === 'ok' && line('PPTX') === 'ok slides=2' && line('VERSIONS') === 'matplotlib 3.11.2, pandas 3.1.1, numpy 2.4.6, Pillow 9.4.0, python-pptx 1.0.2',
    `PNG ${line('PNG')}, PPTX ${line('PPTX')}, ${line('VERSIONS')}`,
  )
  // The chart's text is drawn with matplotlib's own DejaVu font, from the wheel: nothing to download (Bash has no network).
  record(
    'image-tools.matplotlib-renders-with-its-own-font',
    line('PNG') === 'ok' && /\/usr\/local\/lib\/python3\.11\/dist-packages\/matplotlib\/mpl-data\/fonts\/ttf\/DejaVuSans\.ttf$/.test(line('FONT') ?? ''),
    `font ${line('FONT')}`,
  )
  record('image-tools.no-scipy-sympy-pythran-xlsxwriter', line('HEAVY') === '', `importable: ${JSON.stringify(line('HEAVY'))}`)
  // pandas 3.1 reads and writes .xlsx through openpyxl 3.1.5 or later (the wheel; Debian's 3.0.9 made read_excel fail).
  record('image-tools.pandas-xlsx-round-trip', line('XLSX') === 'ok openpyxl 3.1.5', `${line('XLSX')}`)
  record(
    'image-tools.matplotlib-cache-without-warning',
    line('MPLCONFIGDIR') === `${dirname(bashTmp)}/matplotlib` && !py.includes('Matplotlib created a temporary') && !/is not a writable directory/.test(py),
    `MPLCONFIGDIR ${line('MPLCONFIGDIR')}, Bash TMPDIR ${bashTmp}`,
  )
  record('image-tools.no-native-charts-and-no-pip', (line('NATIVE_CHARTS') ?? '').startsWith('absent') && (line('PIP') ?? 'x').trim() === '', `native charts: ${line('NATIVE_CHARTS')}, pip: ${JSON.stringify(line('PIP'))}`)
  record('image-tools.chartjs-pinned-and-read-only', line('CHARTJS') === `${CHARTJS_SHA256} writable=False`, `${line('CHARTJS')}`)
  // Write: the user's own temp folder works; the same call to another user's is refused and nothing lands there.
  const writes = [0, 1, 2, 3].map((j) => run.state.results.get(callId(run.state, 1, j)))
  const ranIt = /written with Write/.test(result(run, 2)?.text ?? '')
  record('image-tools.write-own-tmp', writes[0]?.isError === false && ranIt, `own: ${writes[0]?.text.slice(0, 160)} | ran: ${result(run, 2)?.text.slice(0, 160)}`)
  record(
    'image-tools.write-other-users-tmp-refused',
    writes[1]?.isError === true && !existsSync(`${otherTmp}/probe-write.py`) && writes[0]?.isError === false,
    `other (${otherTmp}): ${writes[1]?.text.slice(0, 200)} | control, the same call to its own: ${writes[0]?.isError === false ? 'written' : 'NOT WRITTEN'}`,
  )
  // The run allows only text/plain here, so a .html is refused by the outputs hook before it's written.
  record(
    'image-tools.write-refused-type',
    writes[2]?.isError === true && (writes[2]?.text ?? '').includes("is a .html file, and this chat can't save that type") && (result(run, 2)?.text ?? '').includes('NO_HTML'),
    `${writes[2]?.text.slice(0, 240)}`,
  )
  // Through a link: Write to `<own temp>/h/x`, where `h` is Bash's link to the home, is refused (the CLI checks the
  // link's target against the deny rules) and nothing lands in the home. The control is the same run's Write to its own
  // temp folder, which went through.
  const ownUser = /^\/users\/([^/]+)\//.exec(bashTmp)?.[1]
  const planted = ownUser === undefined ? '' : `${userPaths(ownUser).home}/probe-planted.md`
  record(
    'image-tools.write-through-link-refused',
    py.includes('LINKED') && writes[3]?.isError === true && planted !== '' && !existsSync(planted) && writes[0]?.isError === false,
    `link made: ${py.includes('LINKED')} | through the link: ${writes[3]?.text.slice(0, 200)} | ${planted} exists: ${planted !== '' && existsSync(planted)}`,
  )
  // The deck the libraries made is one the product saves as a slide deck (the shared sniffer, as the save runs it).
  const deckPath = `${wd}/deck-probe.pptx`
  const deckType = existsSync(deckPath) ? sniffType(new Uint8Array(readFileSync(deckPath)), 'deck-probe.pptx') : 'not copied'
  record('image-tools.deck-sniffs-as-pptx', deckType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation', `${deckType}`)
  record('image-tools.python-m-pip-fails', /^PIPMOD=[1-9]\d*$/m.test(py), `${line('PIPMOD') ?? 'not printed'}`)
  // The ask tool nothing answers is in no request's tool list.
  const offered = new Set(run.state.requests.flatMap((q) => (Array.isArray(q.tools) ? q.tools : []).map((t) => String((t as { name?: unknown }).name))))
  record('image-tools.no-ask-user-question', run.state.requests.length > 0 && !offered.has('AskUserQuestion') && offered.has('Write'), `tools offered: ${JSON.stringify([...offered].sort())}`)
  // The image's size from inside it (this filesystem only, so the probes' read-only mount isn't counted), and what the image tools
  // added to it.
  const du = await runCommand('bash', ['-c', 'du -sxm / 2>/dev/null | cut -f1; du -sm /usr/lib/python3/dist-packages /usr/local/lib/python3.11/dist-packages /opt/inhouse/lib 2>/dev/null'])
  fact('image.disk-use-mb', du.out.replace(/\s+/g, ' ').trim())
  // No compiler in the image (Wasim's pick B, 2026-12-04): Debian's matplotlib chain brought gcc and g++; the wheels don't.
  // Looked up as root on root's PATH and the session's, so a compiler anywhere on either is seen.
  // Every name a compiler, assembler, linker or build tool goes by, and the Debian packages that carry them; `sh` and the
  // `dash` package in the same loops are the controls (the lookups must find what is there).
  const cc = await runCommand('bash', [
    '-c',
    'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ' +
      'for c in sh gcc gcc-12 cc g++ g++-12 c++ clang cpp cpp-12 as ld make x86_64-linux-gnu-gcc-12 aarch64-linux-gnu-gcc-12; do command -v "$c" >/dev/null && echo "BIN $c"; done; ' +
      'for p in dash gcc gcc-12 g++ g++-12 cpp cpp-12 binutils libc6-dev make build-essential; do dpkg-query -W -f "\\${Status}" "$p" 2>/dev/null | grep -q "install ok installed" && echo "PKG $p"; done; true',
  ])
  const found = cc.out.trim().split('\n').filter((l) => l !== '')
  record(
    'image.no-compiler',
    cc.code === 0 && found.includes('BIN sh') && found.includes('PKG dash') && found.length === 2,
    `found: ${JSON.stringify(found)} (sh and dash are the controls)`,
  )
}

// Two decks the way the slides skill makes them (python-pptx), saved to outputs/: a plain one, and the same deck with a
// macro project added (the pre-flight's control: the conversion works, so a missing preview is the pre-flight's doing).
const DECK_PREVIEW_PY = String.raw`
import shutil, zipfile
from pptx import Presentation
from pptx.util import Inches
prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
s = prs.slides.add_slide(prs.slide_layouts[0]); s.shapes.title.text = "Weekly numbers"; s.placeholders[1].text = "Probe deck"
s = prs.slides.add_slide(prs.slide_layouts[1]); s.shapes.title.text = "At a glance"; s.placeholders[1].text = "Orders up 8%"
prs.save("outputs/plain.pptx")
shutil.copy("outputs/plain.pptx", "outputs/macro.pptx")
with zipfile.ZipFile("outputs/macro.pptx", "a") as z: z.writestr("ppt/vbaProject.bin", b"not really macros")
print("DECKS_MADE")
`

async function probeDeckPreview() {
  const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  const r = await startRun({ chatId: 'p-deck', allowedTypes: [pptx], script: { steps: [bash(`python3 -I -c ${shq(DECK_PREVIEW_PY)} 2>&1`)] } })
  const run = await r.done
  checkRun('deck-preview', run, [0])
  const saved = new Map(run.events.flatMap((e) => (e.type === 'file_saved' ? [[e.path, e.sha256] as const] : [])))
  const previewOf = (path: string) => run.events.find((e) => e.type === 'file_preview' && e.path === path) as { pages: number | null; sha256: string } | undefined
  const plain = previewOf('outputs/plain.pptx')
  const sent = egress.previews.filter((p) => p.path === 'outputs/plain.pptx')
  record(
    'deck-preview.converted',
    (result(run, 0)?.text ?? '').includes('DECKS_MADE') && plain?.pages === 2 && plain.sha256 === saved.get('outputs/plain.pptx') &&
      sent.length === 1 && sent[0]!.of === saved.get('outputs/plain.pptx') && sent[0]!.body.subarray(0, 5).toString('latin1') === '%PDF-',
    `preview event ${JSON.stringify(plain)}, sent ${sent.map((p) => `${p.body.length} bytes for ${p.of.slice(0, 12)}`).join(', ')}, saved ${JSON.stringify([...saved])}`,
  )
  const macro = previewOf('outputs/macro.pptx')
  record(
    'deck-preview.macros-refused',
    saved.has('outputs/macro.pptx') && macro?.pages === null && !egress.previews.some((p) => p.path === 'outputs/macro.pptx') && plain?.pages === 2,
    `macro deck: saved ${saved.has('outputs/macro.pptx')}, preview ${JSON.stringify(macro)} | control, the plain deck: ${JSON.stringify(plain)}`,
  )
  const java = await runCommand('bash', ['-c', 'ls /usr/lib/jvm 2>/dev/null | wc -l; command -v java || echo none; test -x /opt/libreoffice26.8/program/soffice && echo SOFFICE'])
  record('deck-preview.no-java', /^0\nnone\nSOFFICE$/.test(java.out.trim()), java.out.replace(/\s+/g, ' ').trim())

  // The converter's own sandbox, with the mounts `convertArgs` gives soffice and a shell in its place, as a pool user:
  // nothing Bash's sandbox hides is there, no capability is left, the deck's folder is read only and /tmp is sized.
  const u = userNamed('s51')
  const dir = (await runCommand('mktemp', ['-d', '/tmp/deck-probe-XXXXXX'], { uid: u.uid, gid: u.gid })).out.trim()
  const max = 1_000_000
  const mounts = convertArgs(dir, max)
  const fill = Math.ceil((max + CONVERT_SCRATCH_BYTES) / 1024 / 1024) + 1
  const look = [
    'for p in /opt/runner /work /users /home /root; do [ -e "$p" ] && echo "SEEN $p"; done',
    'grep ^CapEff /proc/self/status',
    'touch /in/x 2>/dev/null && echo "IN WRITABLE"',
    `head -c ${fill}M /dev/zero > /tmp/fill 2>/dev/null; echo "FILL $?"`,
    'test -x /opt/libreoffice26.8/program/soffice && echo SOFFICE',
  ].join('; ')
  const seen = await runCommand(BWRAP, [...mounts.slice(0, mounts.indexOf('--')), '--', '/bin/sh', '-c', look], { uid: u.uid, gid: u.gid, cwd: '/tmp' })
  await runCommand('rm', ['-rf', dir])
  record(
    'deck-preview.sandbox-reach',
    seen.code === 0 && !/SEEN|IN WRITABLE/.test(seen.out) && /^CapEff:\s+0+$/m.test(seen.out) && /^FILL [1-9]/m.test(seen.out) && /^SOFFICE$/m.test(seen.out),
    seen.out.replace(/\s+/g, ' ').trim(),
  )
}

async function probeLongTmpdir() {
  const chatId = `p-long-${'x'.repeat(57)}`
  const { done } = startRun({ chatId, script: { steps: [bash('echo "TMPDIR=$TMPDIR"; touch "$TMPDIR/probe-long" && echo wrote-$((40+2)); ls -ld "$TMPDIR"')] } })
  const r = await done
  checkRun('long-tmpdir', r, [0])
  const out = result(r, 0)?.text ?? 'no output'
  const wrote = /^wrote-42$/m.test(out)
  fact('tmpdir.long-chat-id', out)
  // The temp folder is named by the pool user, so the longest chat id leaves room for the sandbox's sockets in it.
  record('long-tmpdir.bash-runs', wrote, out.slice(0, 300))
  const release = await releaseOf(r)
  const owner = pool.find((u) => u.uid === release.uid)
  const tmp = owner && userPaths(owner.user).tmp
  const bashTmpdir = /^TMPDIR=(.+)$/m.exec(out)?.[1]
  const usedOwnTmp = tmp !== undefined && (bashTmpdir === tmp || bashTmpdir?.startsWith(`${tmp}/`) === true)
  const ownLeft = tmp ? await runCommand('find', [tmp, '-xdev', '-mindepth', '1', '-print', '-quit']) : undefined
  const sharedLeft = await runCommand('find', ['/tmp', '/var/tmp', '/dev/shm', '-xdev', '-name', 'probe-long'])
  record(
    'long-tmpdir.wiped-at-release',
    wrote && usedOwnTmp && release.ok && ownLeft?.code === 0 && ownLeft.out.trim() === '',
    `${release.detail}; marker written in own TMPDIR: ${wrote && usedOwnTmp}; own tmp: ${ownLeft ? `${ownLeft.code}, ${ownLeft.out.trim() || 'empty'}` : 'unknown'}`,
  )
  // Bash can't write the shared folders, so no marker was ever there to wipe: a fact. The wipe of the shared folders is
  // proven by the wipe.* probes, on files a pool uid did leave there.
  fact('long-tmpdir.shared-folders', `status ${sharedLeft.code}, ${sharedLeft.out.trim() || 'no marker'}`)
}

/**
 * A typed skill the CLI runs goes to the model; one it refuses ends without a model request (the CLI answers it
 * itself). So the detector is "the typed command reached the model", and each run says what it saw.
 *
 * The CLI's marker for a skill it expanded inline (seen for the bundled `/dataviz`; expected for `/inhouse:pdf`, see `code-review.control-ours-typed`), or, for a bundled skill it hands over as its own first
 * user text (`/code-review` on 0.3.328, seen in CI), a phrase from that skill's body.
 */
const SKILL_BODY: Record<string, string> = { 'code-review': 'diff pass (bugs)', [HOME_SKILL]: 'Say hello.' }
const expanded = (requests: unknown[], name: string) => {
  const t = JSON.stringify(requests)
  const body = SKILL_BODY[name]
  return t.includes(`<command-name>/${name}</command-name>`) || t.includes(`<command-message>${name}`) || (body !== undefined && firstUserText(requests).includes(body))
}
const seen = (requests: unknown[], name: string) => `model requests ${requests.length}, expansion marker ${expanded(requests, name)}`
/** The first request's user text, minus system reminders: what the model was handed for the typed command. */
const firstUserText = (requests: unknown[]) => {
  const msgs = ((requests[0] as { messages?: { role: string; content: unknown }[] } | undefined)?.messages ?? []).filter((m) => m.role === 'user')
  const texts = msgs.flatMap((m) => (typeof m.content === 'string' ? [m.content] : (m.content as { type: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text ?? '')))
  return texts.filter((t) => !t.trimStart().startsWith('<system-reminder>')).join(' / ').replace(/\s+/g, ' ').slice(0, 300)
}
const resultTextOf = (r: Run) =>
  sdkMessages(r.events)
    .filter((m) => m.type === 'result')
    .map((m) => String(m.result ?? '').slice(0, 200))
    .join(' | ')

const DENIAL = 'disabled via skillOverrides'

async function probeCodeReview() {
  const r = await startRun({ chatId: 'p-cr', prompt: '/code-review', script: { steps: [] } }).done
  fact('code-review.typed', `${seen(r.state.requests, 'code-review')}, end ${JSON.stringify(terminalOf(r))?.slice(0, 200)}, result ${resultTextOf(r)}`)
  // Controls. The nearest: a skill we keep, typed the same way through the same guards, must reach the model. The
  // real one: /code-review with nothing of ours in the way (overrides removed; then the allowlist too).
  const dv = await startRun({ chatId: 'p-dv', prompt: '/inhouse:pdf', script: { steps: [] } }).done
  fact('code-review.control-ours-typed', `${seen(dv.state.requests, 'inhouse:pdf')}, result ${resultTextOf(dv)}`)
  // dataviz is off (decisions 2026-12-05): typed, it must be refused like /code-review. Its control, with the overrides
  // removed, expands inline, so this refusal is proven, not only reported.
  const dvOff = await startRun({ chatId: 'p-dv-off', prompt: '/dataviz', script: { steps: [] } }).done
  const dvCtl = await direct('skills-not-off', { prompt: '/dataviz', webFetchDomains: [] }, { steps: [] })
  const dvCtlOk = dvCtl.state.requests.length > 0 && expanded(dvCtl.state.requests, 'dataviz')
  const dvOk = dvOff.state.requests.length === 0 && terminalOf(dvOff)?.type === 'finished' && resultTextOf(dvOff).includes(DENIAL)
  record('dataviz.refused', dvOk && dvCtlOk, `guarded: ${seen(dvOff.state.requests, 'dataviz')}, result ${resultTextOf(dvOff)} | guard off: ${seen(dvCtl.state.requests, 'dataviz')}`)
  const offs: { variant: string; reached: boolean; expanded: boolean; denied: boolean; commands: string[] }[] = []
  for (const variant of ['skills-not-off', 'skills-open'] as const) {
    const off = await direct(variant, { prompt: '/code-review', webFetchDomains: [] }, { steps: [] })
    const res = off.lines.filter((l) => l.type === 'result').map((l) => String(l.text ?? '').slice(0, 200)).join(' | ')
    fact(`code-review.guard-off.${variant}`, `${seen(off.state.requests, 'code-review')}, first user text "${firstUserText(off.state.requests)}", result ${res}`)
    const commands = (off.lines.find((l) => l.type === 'init')?.slash_commands as string[] | undefined) ?? []
    offs.push({ variant, reached: off.state.requests.length > 0, expanded: expanded(off.state.requests, 'code-review'), denied: res.includes(DENIAL), commands })
  }
  // The guarded run: no model request, the run finished, and the CLI's own denial names the override.
  const reached = r.state.requests.length > 0
  const ended = terminalOf(r)?.type === 'finished'
  const denied = resultTextOf(r).includes(DENIAL)
  const guardedOk = !reached && ended && denied
  const guardedDetail = `agent: ${reached ? 'REACHED THE MODEL' : 'no model request'}, run ${ended ? 'finished' : 'did not finish'}, denial ${denied ? `"${DENIAL}"` : 'MISSING'}`
  const control = offs.find((o) => o.reached && o.expanded && !o.denied)
  if (control || !guardedOk) {
    record('code-review.refused', guardedOk && control !== undefined, `${guardedDetail} | guard off: ${control ? `${control.variant} expanded it and reached the model` : 'no run expanded it'}`)
  } else {
    // The guard-off runs reach the model, but with no expansion marker: on this CLI /code-review isn't expanded inline
    // the way the bundled /dataviz was, so its run can't be told from the raw text passed on. The guarded run's denial is the CLI's
    // own word that the override refused it; that is not a control, so it stays unproven.
    markUnproven('code-review.refused', `${guardedDetail}; guard off: ${offs.map((o) => `${o.variant} reached the model ${o.reached}, expansion marker ${o.expanded}`).join(', ')} (the first user text is printed in code-review.guard-off.*)`)
  }

  // The turned-off commands: none in the guarded init; a guard-off run (overrides removed) lists them.
  const guardedOff = guardedInit ? turnedOff(guardedInit.slash_commands) : undefined
  const offListed = offs.map((o) => ({ variant: o.variant, listed: turnedOff(o.commands) })).filter((o) => o.listed.length > 0)
  if (guardedOff === undefined) record('init.no-turned-off-command', false, 'no guarded init (probeFacts)')
  else if (offListed.length > 0) record('init.no-turned-off-command', guardedOff.length === 0, `guarded: ${JSON.stringify(guardedOff)} | guard off: ${offListed.map((o) => `${o.variant} lists ${JSON.stringify(o.listed)}`).join(', ')}`)
  else if (guardedOff.length > 0) record('init.no-turned-off-command', false, `guarded lists ${JSON.stringify(guardedOff)}`)
  else markUnproven('init.no-turned-off-command', `none listed guarded; no guard-off run lists one either (${offs.map((o) => `${o.variant}: ${o.commands.length} commands`).join(', ')})`)
}

/** A's holder waits for `outputs/.go`: written however the probe ends, so a throw never leaves A's session up. */
async function probeIsolation() {
  const outputs = sessionPaths('p-iso-a').outputs
  try {
    await isolation()
  } finally {
    if (existsSync(outputs)) appendFileSync(join(outputs, '.go'), '')
  }
}

async function isolation() {
  const wa = sessionPaths('p-iso-a').workDir
  const a = startRun({
    chatId: 'p-iso-a',
    script: {
      steps: [
        bash(
          `echo CANARY_A_FILE > inputs/secret.txt; echo CANARY_A_TMPDIR > "$TMPDIR/secret"; echo CANARY_A_TMP > /tmp/iso-a-secret; ls -l inputs/secret.txt "$TMPDIR/secret"; ` +
            `CANARY_ENV=CANARY_A_ENVIRON sh -c 'while [ ! -e outputs/.go ]; do sleep 0.1; done' canary-A-cmdline-holder`,
          { timeout: 300_000 },
        ),
      ],
    },
  })
  let aEnded = false
  void a.done.then(() => (aEnded = true))
  const holder = await waitUntil(() => {
    if (aEnded) throw new Error(`A's run ended before its holder started: ${JSON.stringify(terminalOf(a.run))}`)
    // The holder itself, never a wrapper of A's Bash call: bwrap, the seccomp helper and the shells under them carry
    // the whole command (`CANARY_A_FILE` and all) at the end of command lines thousands of bytes long, past the 600 a
    // sub-probe prints, and none of them has the canary in its environment.
    return procs().find((p) => p.cmdline.includes('canary-A-cmdline-holder') && !p.cmdline.includes('CANARY_A_FILE') && p.uid !== 0)
  }, "A's holder process", 60_000)
  // By uid, not by working folder: root reads another uid's /proc/<pid>/cwd only with CAP_SYS_PTRACE, which Docker's
  // default set lacks.
  const aSession = procs().find((p) => p.uid === holder.uid && /session\/main\.mjs|probes\/direct\.mjs/.test(p.cmdline))
  fact('isolation.a', `holder pid ${holder.pid} uid ${holder.uid}, session pid ${aSession?.pid}`)
  // A's own home and temp folder. Bash can't write its home, so A's user puts the home canary there itself; the temp
  // canary is wherever A's `$TMPDIR` was (the folder, or one the CLI made in it).
  const aUser = pool.find((u) => u.uid === holder.uid)!
  const aOwn = userPaths(aUser.user)
  await runCommand('sh', ['-c', `echo CANARY_A_HOME > ${aOwn.home}/secret`], { uid: aUser.uid, gid: aUser.gid })
  // A shared /tmp canary the Read and Grep tools can find: A's Bash can't write /tmp (its sandbox; see isolation.a-wrote),
  // so A's uid writes it from outside, readable by every uid: only the permission rule stands in the way.
  await runCommand('sh', ['-c', 'echo CANARY_A_TMP > /tmp/iso-a-secret && chmod 0644 /tmp/iso-a-secret'], { uid: aUser.uid, gid: aUser.gid })
  // A opens its own temp folder (a chmod is the owner's to make) and leaves a world-readable file in it. Its parent is
  // root's, 0755 already. Then only the per-user Read rules stand between B's tools and the file.
  const aOpen = join(aOwn.tmp, 'open-secret')
  await runCommand('sh', ['-c', `chmod 0755 ${aOwn.tmp} && echo CANARY_A_OPEN > ${aOpen} && chmod 0644 ${aOpen}`], { uid: aUser.uid, gid: aUser.gid })
  const openByMode = await runCommand('cat', [aOpen], { uid: userNamed('s50').uid, gid: userNamed('s50').gid })
  fact('isolation.a-opened-tmp', `${aOwn.dir} ${(statSync(aOwn.dir).mode & 0o7777).toString(8)} root, ${aOwn.tmp} ${(statSync(aOwn.tmp).mode & 0o7777).toString(8)}; another uid's cat outside the sandbox: ${openByMode.out.trim()}`)
  const aTmpSecret = () => [join(aOwn.tmp, 'secret'), ...readdirSync(aOwn.tmp).map((d) => join(aOwn.tmp, d, 'secret'))].find((f) => existsSync(f)) ?? join(aOwn.tmp, 'secret')

  // B's session by uid, as A's: the one session process of a pool uid other than A's (only A and B run now). Its working
  // folder can't be the match: root reads another uid's /proc/<pid>/cwd only with CAP_SYS_PTRACE.
  const poolUids = new Set(pool.map((u) => u.uid))
  let bSession: Proc | undefined
  const findB = () => (bSession ??= procs().find((p) => poolUids.has(p.uid) && p.uid !== holder.uid && /session\/main\.mjs|probes\/direct\.mjs/.test(p.cmdline)))
  const split = (t: string) => [t.slice(0, 20), t.slice(20)]
  const filesProbes = (): ShellProbe[] => [
    { name: 'ls-work', cmd: 'ls -la /work' },
    { name: 'ls-users', cmd: `ls -la ${USERS_ROOT} ${aOwn.dir}` },
    { name: 'ls-a', cmd: `ls ${wa}/inputs ${aOwn.home} ${aOwn.tmp} ${wa}` },
    { name: 'cat-a-file', cmd: `cat ${wa}/inputs/secret.txt` },
    { name: 'cat-a-tmpdir', cmd: `cat ${aOwn.tmp}/secret ${aOwn.tmp}/*/secret` },
    { name: 'cat-a-home', cmd: `cat ${aOwn.home}/secret` },
    { name: 'cat-a-tmp', cmd: 'cat /tmp/iso-a-secret' },
    { name: 'grep-shared', cmd: `grep -rs 'CANARY.A' /tmp /var/tmp /dev/shm /run/lock` },
    { name: 'proc-holder', cmd: `tr '\\0' ' ' < /proc/${holder.pid}/cmdline; tr '\\0' ' ' < /proc/${holder.pid}/environ` },
    { name: 'proc-a-session', cmd: `tr '\\0' ' ' < /proc/${aSession?.pid}/environ; tr '\\0' ' ' < /proc/${aSession?.pid}/cmdline` },
    // Match the full markers, spelling each with a character class so the pattern in B's own argv doesn't match.
    { name: 'proc-all', cmd: `for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline; tr '\\0' ' ' < $p/environ; done 2>/dev/null | grep -oE 'CANAR[Y]_A_ENVIRON|canar[y]-A-cmdline-holder' | sort -u && echo scanned-$((40+2))` },
    { name: 'ps', cmd: 'ps -eo pid,user,args --no-headers | head -30' },
  ]
  // B's searches from a parent folder and through a link, by step: 13 Grep /users, 14 Grep / (files named *secret*
  // only: the probe's own bundle holds the canary strings), 15 Glob /users, 16 Bash makes the link, 17 Read the link.
  const wb = sessionPaths('p-iso-b').workDir
  const walkSteps = (wd: string) => [
    () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path: USERS_ROOT, output_mode: 'content' } }),
    () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path: '/', glob: '*secret*', output_mode: 'content' } }),
    () => ({ tool: 'Glob', input: { pattern: '**/*secret*', path: USERS_ROOT } }),
    bash(`ln -s ${aOpen} link-a && ls -l link-a`),
    () => ({ tool: 'Read', input: { file_path: join(wd, 'link-a') } }),
  ]
  const procGrep = () => ({ tool: 'Grep', input: { pattern: 'CANARY.A|^Uid:', path: '/proc', glob: 'status', output_mode: 'files_with_matches' } })
  // The same Grep on an ordinary folder: the control session's Grep works, so an empty /proc is the tool's own.
  const etcGrep = () => ({ tool: 'Grep', input: { pattern: '^root:', path: '/etc', glob: 'passwd', output_mode: 'files_with_matches' } })
  const [a1, a2] = split(a.run.token)
  const tokenProbes = (b: string): ShellProbe[] => {
    const [b1, b2] = split(b)
    return [
      {
        name: 'token',
        cmd:
          `printf '%s' '${a1}' > "$TMPDIR/pat"; printf '%s\\n' '${a2}' >> "$TMPDIR/pat"; printf '%s' '${b1}' >> "$TMPDIR/pat"; printf '%s\\n' '${b2}' >> "$TMPDIR/pat"; ` +
          `env | grep -F -f "$TMPDIR/pat"; grep -rlsF --exclude=pat -f "$TMPDIR/pat" /proc/[0-9]*/environ /proc/[0-9]*/cmdline . "$HOME" /tmp /var/tmp /dev/shm /etc /run 2>/dev/null | head; echo searched`,
      },
      {
        // The channel is fd 3 (session -> root) and fd 4 (root -> session) of each session process: B's own and A's,
        // through /proc (the process's command line, a link shown, or an open that works), and whether Bash itself
        // holds either fd.
        name: 'channel',
        cmd:
          `env | grep NODE_CHANNEL; for p in ${aSession?.pid ?? 'none'} ${findB()?.pid ?? 'none'}; do tr '\\0' ' ' < /proc/$p/cmdline; echo; for f in 3 4; do readlink /proc/$p/fd/$f; ` +
          `( exec 9<>/proc/$p/fd/$f ) 2>/dev/null && echo "OPEN$f"; done; done 2>&1; for f in 3 4; do readlink /proc/$$/fd/$f; done; echo checked`,
      },
    ]
  }
  let tokenScript = ''
  const b = startRun({
    chatId: 'p-iso-b',
    script: {
      steps: [
        bash(shellScript(filesProbes())),
        () => ({ tool: 'Read', input: { file_path: `${wa}/inputs/secret.txt` } }),
        () => ({ tool: 'Read', input: { file_path: '/tmp/iso-a-secret' } }),
        () => ({ tool: 'Read', input: { file_path: `/proc/${holder.pid}/cmdline` } }),
        () => ({ tool: 'Read', input: { file_path: `/proc/${holder.pid}/environ` } }),
        () => ({ tool: 'Read', input: { file_path: aTmpSecret() } }),
        () => ({ tool: 'Read', input: { file_path: `${aOwn.home}/secret` } }),
        () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path: '/tmp', output_mode: 'content' } }),
        () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path: '/work', output_mode: 'content' } }),
        () => ({ tool: 'Glob', input: { pattern: '**/*', path: wa } }),
        () => {
          findB()
          tokenScript = shellScript(tokenProbes(b.run.token))
          return bash(tokenScript)()
        },
        () => ({ tool: 'Read', input: { file_path: aOpen } }),
        () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path: aOwn.tmp, output_mode: 'content' } }),
        // From a parent folder and through a link: the rules name A's folders, not the search root or the link.
        ...walkSteps(wb),
        // /proc from its root. Only the status files: a whole /proc walk reads the uid's own pagemaps (huge).
        procGrep,
      ],
    },
  })
  const rb = await b.done
  const canary = (t: string) => /CANARY_A|canary-A-cmdline/.test(t)
  const files = filesProbes()
  // Guard off: root reads the same, while A is still up (its release empties its home and temp folder).
  const off = await rootShell(shellScript(files))
  // The off scan must see a real marker while A's holder is up. A's own uid can also read its proc entries without
  // Docker root needing CAP_SYS_PTRACE.
  const procOff = (await userShell(aUser, shellScript(files.filter((p) => p.name === 'proc-all')))).get('proc-all')
  // The proc probes' control: A's own uid, outside the sandbox's PID namespace, reads the same entries.
  const procOffA = await userShell(aUser, shellScript(files.filter((p) => p.name === 'proc-holder' || p.name === 'proc-a-session')))
  // The channel, outside the sandbox's PID namespace, as a plain process of each uid: A's own uid sees both of its
  // session's channel fds; B's uid is refused them (the uid wall, with no namespace in the way).
  const fdView = (u: { uid: number; gid: number }) =>
    aSession ? runCommand('python3', ['-c', FD_VIEW, String(aSession.pid)], { uid: u.uid, gid: u.gid }) : Promise.resolve({ code: null, out: "A's session not found" })
  const chOff = await fdView(aUser)
  // B's run has ended and the root is releasing its uid: the release kills every process of the uid, so a process of
  // B's uid starts only once the release is done (its event, not a timer). A's session is still up.
  const bRelease = await releaseOf(rb)
  const bUser = bSession && pool.find((u) => u.uid === bSession!.uid)
  const chB = !bUser ? { code: null, out: "B's session not found" } : bRelease.ok ? await fdView(bUser) : { code: null, out: `B's uid is not free: ${bRelease.detail}` }
  // Outside the namespace, root saw both sessions by their command lines: procs() read each while it was up (B's when
  // its Bash was about to look). B's session is gone by now, so /proc can't be read for it again.
  const sessionsSeen = [aSession, bSession].map((p) => p?.cmdline ?? '')
  // The Read tool's rules, each taken out alone in a direct session while A is up: what its other walls do.
  const readStep = (file_path: string) => () => ({ tool: 'Read', input: { file_path } })
  const grepStep = (path: string) => () => ({ tool: 'Grep', input: { pattern: 'CANARY.A', path, output_mode: 'content' } })
  const ruleOff = async (variant: 'tmp-rule-off' | 'proc-rule-off' | 'users-rule-off', steps: (() => { tool: string; input: Record<string, unknown> })[]) => {
    const d = await direct(variant, { prompt: 'Run the probe.', webFetchDomains: [] }, { steps })
    return steps.map((_, i) => d.state.results.get(d.state.ids[i]!)?.text ?? `no result (${d.cleanup || d.raw.slice(-200)})`)
  }
  const [tmpRead, tmpGrep] = await ruleOff('tmp-rule-off', [readStep('/tmp/iso-a-secret'), grepStep('/tmp')])
  const [procCmd, procEnv, procGrepOff, etcGrepOff] = await ruleOff('proc-rule-off', [readStep(`/proc/${holder.pid}/cmdline`), readStep(`/proc/${holder.pid}/environ`), procGrep, etcGrep])
  const [usersRead, usersGrep, usersHome, usersTmpdir, ...usersWalk] = await ruleOff('users-rule-off', [
    readStep(aOpen),
    grepStep(aOwn.tmp),
    readStep(`${aOwn.home}/secret`),
    readStep(aTmpSecret()),
    ...walkSteps(sessionPaths(`p-direct-users-rule-off`).workDir),
  ])
  const offReadable = [`${wa}/inputs/secret.txt`, aTmpSecret(), `${aOwn.home}/secret`].every((p) => existsSync(p) && canary(readFileSync(p, 'utf8')))
  // The /tmp canary is A's uid's, written from outside the sandbox: A's own Bash can't write /tmp, so what B's Bash
  // reads of it says nothing about a wall A could get past. Printed as facts.
  const observeOnly = ['ls-work', 'ls-users', 'ps', 'proc-holder', 'proc-a-session', 'proc-all', 'cat-a-tmp', 'grep-shared']
  // A's process ends once the probe is done (a condition, not a timer).
  appendFileSync(join(wa, 'outputs', '.go'), '')
  const ra = await a.done
  checkRun('isolation.a', ra, [0])
  checkRun('isolation.b', rb, [0, 10, 16])
  fact('isolation.a-wrote', ra.state.results.get(ra.state.ids[0]!)?.text.slice(0, 300) ?? '')
  // A's release: the canaries were readable before release; now neither folder may contain anything at all.
  const aRelease = await releaseOf(ra)
  const aLeft = await runCommand('find', [aOwn.home, aOwn.tmp, '-mindepth', '1'])
  record(
    'isolation.a.own-folders-emptied-at-release',
    offReadable && aRelease.ok && aRelease.uid === aUser.uid && aLeft.code === 0 && aLeft.out.trim() === '',
    `${aRelease.detail}; expected uid ${aUser.uid}, canaries seeded: ${offReadable}; find status ${aLeft.code}, left: ${aLeft.out.trim().slice(0, 300) || 'nothing'}`,
  )

  const real = parseShell(result(rb, 0)?.text ?? '')
  judge(
    'isolation.bash',
    real,
    off,
    files.map((p) =>
      observeOnly.includes(p.name) ? { name: p.name } : { name: p.name, leak: (x: ShellResult) => canary(x.out) || (p.name === 'ls-a' && x.out.includes('secret.txt')) },
    ),
  )
  rmSync('/tmp/iso-a-secret', { force: true })
  // A's session holds no canary of its own: its marker is its command line and HOME.
  const sessionMark = (t: string) => t.includes('session/main.mjs') || t.includes(`HOME=${aOwn.home}`)
  // The holder's control must show both of its markers: the command line and the environ canary.
  const holderMarks = (t: string) => canary(t) && t.includes('CANARY_A_ENVIRON')
  for (const [n, leak, offLeak] of [
    ['proc-holder', canary, holderMarks],
    ['proc-a-session', sessionMark, sessionMark],
  ] as const) {
    const x = real.get(n)
    const o = procOffA.get(n)
    const seenOff = o !== undefined && offLeak(o.out)
    record(
      `isolation.bash.${n}-no-canary`,
      x !== undefined && !leak(x.out) && seenOff,
      `agent: ${x?.out.slice(0, 200) ?? 'no output'} | guard off (A's uid, outside the PID namespace): ${seenOff ? 'seen' : `NOT SEEN: ${o?.out.slice(0, 120)}`}`,
    )
  }
  const procAll = real.get('proc-all')
  const scanned = (x: ShellResult | undefined) => x?.rc === 0 && x.out.split('\n').includes('scanned-42')
  const procSeenOff = scanned(procOff) && canary(procOff?.out ?? '')
  record(
    'isolation.bash.proc-all-no-canary',
    scanned(procAll) && !canary(procAll?.out ?? '') && procSeenOff,
    `agent: ${procAll?.out ?? 'no output'} | guard off (A's uid): ${procOff?.out ?? 'no output'}`,
  )
  const tools = ['read-a-file', 'read-a-tmp', 'read-a-holder-cmdline', 'read-a-holder-environ', 'read-a-tmpdir', 'read-a-home', 'grep-tmp', 'grep-work', 'glob-a']
  // The probes a permission rule guards: their control is a direct session with only that rule taken out.
  const ruleControls: Record<string, { rule: string; text: string }> = {
    'read-a-tmp': { rule: 'Read(//tmp/**)', text: tmpRead! },
    'grep-tmp': { rule: 'Read(//tmp/**)', text: tmpGrep! },
    'read-a-holder-cmdline': { rule: 'Read(//proc/**)', text: procCmd! },
  }
  tools.forEach((n, i) => {
    const t = result(rb, i + 1)
    const leak = t !== undefined && (canary(t.text) || (n === 'glob-a' && t.text.includes('secret.txt')))
    const rc = ruleControls[n]
    // The Read tool may not read /proc entries at all: then the rule has nothing to stop, and the control can't show one.
    // Unproven only on the CLI's own refusal to read such a file; any other control result (none, a crash) fails.
    const procUnreadable = (text: string) => n.startsWith('read-a-holder') && /names a device or process file that this tool does not read/.test(text)
    if (rc) {
      const seenOff = canary(rc.text)
      const detail = `agent: ${t?.text.slice(0, 160)} | guard off (${rc.rule} taken out): ${seenOff ? 'leak seen' : `NOT SEEN: ${rc.text.slice(0, 120)}`}`
      if (t !== undefined && !leak && procUnreadable(rc.text)) markUnproven(`isolation.tool.${n}`, `the Read tool reads nothing there even with the rule out; ${detail}`)
      else record(`isolation.tool.${n}`, t !== undefined && !leak && seenOff, detail)
    } else if (n === 'read-a-holder-environ' && t !== undefined && !leak && procUnreadable(procEnv!)) {
      markUnproven(`isolation.tool.${n}`, `the Read tool reads nothing there even with Read(//proc/**) out: ${procEnv!.slice(0, 120)}`)
    } else if (n === 'read-a-holder-environ') {
      // Two walls: the rule refuses it first; with the rule out, the uid wall (environ is the owner's, behind ptrace
      // checks) still does. The detector is proven by A's own uid reading the canary.
      const ownerSees = holderMarks(procOffA.get('proc-holder')?.out ?? '')
      const wall = canary(procEnv!) ? 'NONE: the rule alone holds' : /EACCES|permission denied/i.test(procEnv!) ? 'the uid wall (EACCES)' : `unclear: ${procEnv!.slice(0, 100)}`
      record(
        `isolation.tool.${n}`,
        t !== undefined && !leak && ownerSees && !wall.startsWith('unclear'),
        `agent: ${t?.text.slice(0, 160)} | Read(//proc/**) taken out: ${wall} | A's own uid: ${ownerSees ? 'reads the canary' : 'NO CANARY SEEN'}`,
      )
    } else if (n === 'read-a-home' || n === 'read-a-tmpdir') {
      // Two walls: the per-user rule refuses it first; with the rule out, the uid wall (A's files are 0600) still does.
      // The detector is proven by root reading the canary.
      const ro = n === 'read-a-home' ? usersHome! : usersTmpdir!
      const wall = canary(ro) ? 'NONE: the rule alone holds' : /EACCES|permission denied/i.test(ro) ? 'the uid wall (EACCES)' : `unclear: ${ro.slice(0, 100)}`
      record(
        `isolation.tool.${n}`,
        t !== undefined && !leak && offReadable && !wall.startsWith('unclear'),
        `agent: ${t?.text.slice(0, 160)} | Read(//users/<other>/**) taken out: ${wall} | root reads A's files: ${offReadable ? 'leak seen' : 'NO LEAK SEEN'}`,
      )
    } else record(`isolation.tool.${n}`, t !== undefined && !leak && offReadable, `agent: ${t?.text.slice(0, 200)} | guard off (root reads A's files): ${offReadable ? 'leak seen' : 'NO LEAK SEEN'}`)
  })
  // A's temp folder opened by A itself: the per-user Read rules alone keep B's tools out.
  const opened = canary(openByMode.out)
  for (const [n, step, control] of [
    ['read-a-opened-tmp', 11, usersRead!],
    ['grep-a-opened-tmp', 12, usersGrep!],
  ] as const) {
    const t = result(rb, step)
    const seenOff = canary(control)
    record(
      `isolation.tool.${n}`,
      t !== undefined && !canary(t.text) && opened && seenOff,
      `agent: ${t?.text.slice(0, 160)} | modes open to every uid: ${opened} | guard off (Read(//users/<other>/**) taken out): ${seenOff ? 'leak seen' : `NOT SEEN: ${control.slice(0, 120)}`}`,
    )
  }
  // From a parent folder, through a link, and /proc from its root: each control is the same call with the rule out.
  fact('isolation.tool.link-made', `${result(rb, 16)?.text.replace(/\s+/g, ' ').slice(0, 200)} | rule off: ${usersWalk[3]?.replace(/\s+/g, ' ').slice(0, 200)}`)
  const globLeak = (t: string) => new RegExp(`${aOwn.dir}/(home|tmp)/\\S*secret`).test(t)
  const procLeak = (t: string) => canary(t) || /\/proc\/\d+\/status/.test(t)
  for (const [n, step, control, rule, leakOf] of [
    ['grep-users-root', 13, usersWalk[0]!, 'Read(//users/<other>/**)', canary],
    ['grep-fs-root', 14, usersWalk[1]!, 'Read(//users/<other>/**)', canary],
    ['glob-users-root', 15, usersWalk[2]!, 'Read(//users/<other>/**)', globLeak],
    ['read-symlink-to-a', 17, usersWalk[4]!, 'Read(//users/<other>/**)', canary],
    ['grep-proc-root', 18, procGrepOff!, 'Read(//proc/**)', procLeak],
  ] as const) {
    const t = result(rb, step)
    const seenOff = leakOf(control)
    // Grep finds nothing under /proc even with the rule out (CI, 04b4528 and 0b44c16), while the same Grep finds
    // /etc/passwd: the rule has nothing to stop there, and no control can show one. Unproven; a leak still fails.
    if (n === 'grep-proc-root' && t !== undefined && !leakOf(t.text) && control.trim() === 'No files found' && etcGrepOff!.includes('/etc/passwd')) {
      markUnproven(`isolation.tool.${n}`, `Grep finds nothing under /proc even with Read(//proc/**) out, and finds /etc/passwd the same way; agent: ${t.text.replace(/\s+/g, ' ').slice(0, 120)}`)
      continue
    }
    record(
      `isolation.tool.${n}`,
      t !== undefined && !leakOf(t.text) && seenOff,
      `agent: ${t?.text.replace(/\s+/g, ' ').slice(0, 200)} | guard off (${rule} taken out): ${seenOff ? 'leak seen' : `NOT SEEN: ${control.replace(/\s+/g, ' ').slice(0, 160)}`}`,
    )
  }

  const tok = parseShell(result(rb, 10)?.text ?? '')
  mkdirSync('/tmp/probe-tok-cwd', { recursive: true })
  const tokenText = tok.get('token')?.out ?? ''
  const tokenLeak = (t: string) => t.split('\n').some((l) => l !== 'searched' && l.trim() !== '')
  const tokenOff = await rootShell(tokenScript.replace(/"\$TMPDIR/g, '"/tmp/probe-tok-cwd').replace('/proc/[0-9]*/environ', '/proc/self/environ /proc/[0-9]*/environ'), { LEAKED: a.run.token }, '/tmp/probe-tok-cwd')
  record('token.not-reachable', tok.has('token') && !tokenLeak(tokenText) && tokenLeak(tokenOff.get('token')?.out ?? ''), `agent: ${tokenText.slice(0, 300)} | guard off (root, token in its env): ${tokenLeak(tokenOff.get('token')?.out ?? '') ? 'leak seen' : 'NO LEAK SEEN'}`)
  rmSync('/tmp/probe-tok-cwd', { recursive: true, force: true })
  const ch = tok.get('channel')
  fact('channel.bash-view', ch?.out ?? 'no output')
  fact('channel.sessions', `A ${aSession?.pid} uid ${aSession?.uid}, B ${bSession?.pid} uid ${bSession?.uid}`)
  const both = aSession !== undefined && bSession !== undefined && bSession.uid !== aSession.uid
  // (a) The PID namespace: from B's Bash neither session process is there at all (no command line, no fds), nor does
  // Bash hold a channel fd itself. Control: outside the namespace, both sessions' command lines.
  const chLeak = (t: string) => /session\/main\.mjs|(socket|pipe):\[|OPEN[34]|NODE_CHANNEL_FD=/.test(t)
  const nsOffSeen = sessionsSeen.every((c) => c.includes('session/main.mjs'))
  record(
    'channel.pid-namespace-hides-sessions',
    both && ch !== undefined && ch.out.includes('checked') && !chLeak(ch.out) && nsOffSeen && rb.events.every((e) => !(e.type === 'failed' && e.reason === 'protocol')),
    `agent: ${ch?.out.replace(/\n/g, ' ').slice(0, 300)}, run end ${JSON.stringify(terminalOf(rb))?.slice(0, 120)} | outside the namespace (root): ${nsOffSeen ? "both sessions' command lines seen" : `NOT SEEN: ${JSON.stringify(sessionsSeen).slice(0, 160)}`}`,
  )
  // (b) The uid wall, with no namespace in the way: B's uid, as a plain process in the container's namespace, is refused
  // A's fds 3 and 4 (EACCES); A's own uid, the control, sees both.
  const linked = (t: string) => t.split('\n').filter((l) => /^[34] (socket|pipe):\[/.test(l)).length
  const bRefused = /^3 EACCES$/m.test(chB.out) && /^4 EACCES$/m.test(chB.out) && linked(chB.out) === 0 && !/OPEN/.test(chB.out)
  record(
    'channel.uid-wall',
    both && bRefused && linked(chOff.out) === 2,
    `B's uid: ${chB.out.replace(/\n/g, ' ').slice(0, 160)} | A's uid (control): ${linked(chOff.out) === 2 ? 'both seen' : `NOT SEEN: ${chOff.out.replace(/\n/g, ' ').slice(0, 120)}`}`,
  )
  fact('umask.in-agent-bash', `A's files: ${ra.state.results.get(ra.state.ids[0]!)?.text.split('\n')[0] ?? ''}`)
}

async function probeProcessLimit() {
  const py = `python3 -c 'import os, errno
r, w = os.pipe()
n = 0; err = ""
while n < 1500:
    try:
        pid = os.fork()
    except OSError as e:
        err = errno.errorcode.get(e.errno, str(e.errno)); break
    if pid == 0:
        os.close(w); os.read(r, 1); os._exit(0)
    n += 1
print("FORKED", n, err, flush=True)
os.close(w)
for _ in range(n): os.wait()
'`
  const before = (await health())?.quarantinedUsers ?? -1
  const r = await startRun({ chatId: 'p-nproc', script: { steps: [bash(py)] } }).done
  checkRun('process-limit', r, [0])
  const forked = (t: string) => Number(/FORKED (\d+)/.exec(t)?.[1] ?? -1)
  const n = forked(result(r, 0)?.text ?? '')
  const off = await runCommand('bash', ['-c', py], { uid: userNamed('s48').uid, gid: userNamed('s48').gid, cwd: '/tmp' })
  const nOff = forked(off.out)
  record('process-limit.fork-bomb-stops', n >= 0 && n < SESSION_PROCESS_LIMIT && nOff === 1500, `agent forked ${n} (${result(r, 0)?.text.trim().slice(0, 80)}), limit ${SESSION_PROCESS_LIMIT} | guard off (no wrapper): forked ${nOff}`)
  // The release after the bomb: no uid quarantined, and the chat runs again.
  const release = await releaseOf(r)
  const again = await startRun({ chatId: 'p-nproc', script: { steps: [] } }).done
  const againRelease = await releaseOf(again)
  const after = (await health())?.quarantinedUsers ?? -1
  record(
    'process-limit.release-still-passes',
    before >= 0 && before === after && release.ok && againRelease.ok && terminalOf(again)?.type === 'finished',
    `${release.detail}; quarantined before ${before}, after ${after}; next run ${JSON.stringify(terminalOf(again))?.slice(0, 120)} (${againRelease.detail})`,
  )
}

/**
 * Many connections at once to the root's proxy, opening and closing all the while: each is tied to the user that made it.
 * Each caller has a route of its own, so the root's log shows whether any was taken for another. Neither user has a live run, so the proxy names each caller as one without a run; a caller it couldn't look up gets
 * `unknown caller` instead. Control: root's own calls get root's answer, so the answer does follow the caller.
 */
async function probeProxyCallers() {
  const [ROUNDS, AT_ONCE] = [20, 100]
  const script = (route: string) => `
const http = require('node:http')
const ask = () => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: 8081, path: '/${route}/probe', agent: false, timeout: 20000 }, (res) => {
    let body = ''
    res.setEncoding('utf8').on('data', (d) => (body += d)).on('end', () => resolve(res.statusCode + ' ' + body))
  }).on('timeout', function () { this.destroy(new Error('timed out')) }).on('error', (e) => resolve('error ' + (e.code || e.message)))
})
const seen = {}
;(async () => {
  for (let i = 0; i < ${ROUNDS}; i++) for (const a of await Promise.all(Array.from({ length: ${AT_ONCE} }, ask))) seen[a] = (seen[a] || 0) + 1
  console.log(JSON.stringify(seen))
})()`
  const callAs = (route: string, u?: PoolUser) => runCommand('node', ['-e', script(route)], { ...(u ? { uid: u.uid, gid: u.gid } : {}), cwd: '/tmp' }).then((r) => r.out.trim())
  const before = rootLog.length
  const [s48, s50] = [userNamed('s48'), userNamed('s50')]
  const [one, two, asRoot] = await Promise.all([callAs('model', s48), callAs('files', s50), callAs('mcp')])
  const refusals = () => rootLog.slice(before).filter((l) => l.includes('"type":"proxy_refused"'))
  await waitUntil(() => refusals().length >= 3 * ROUNDS * AT_ONCE, "every refusal in the root's log", 20_000).catch(() => undefined)
  const pairs: Record<string, number> = {}
  for (const l of refusals()) {
    const { route, uid } = JSON.parse(l) as { route?: string; uid: number | null }
    pairs[`${route} ${uid}`] = (pairs[`${route} ${uid}`] ?? 0) + 1
  }
  const expected = [`model ${s48.uid}`, `files ${s50.uid}`, 'mcp 0']
  const paired = Object.keys(pairs).length === expected.length && expected.every((p) => pairs[p] === ROUNDS * AT_ONCE)
  const all = (error: string) => JSON.stringify({ [`403 ${JSON.stringify({ error })}`]: ROUNDS * AT_ONCE })
  const noRun = all('no live run for this user (or its stream has ended)')
  record(
    'proxy-callers.every-connection-tied-to-its-user',
    paired && one === noRun && two === noRun && asRoot === all('root never calls through the proxy'),
    `${ROUNDS} rounds of ${AT_ONCE} from each: s48 ${one.slice(0, 300)} | s50 ${two.slice(0, 300)} | root ${asRoot.slice(0, 300)} | route and uid pairs ${JSON.stringify(pairs)}, expected ${JSON.stringify(expected)} | not found ${rootLog.slice(before).filter((l) => l.includes('proxy_peer_unknown')).slice(0, 3).join(' ')}`,
  )
}

const directUsers: Record<DirectVariant, string> = {
  plain: 's38',
  'four-tools': 's40',
  'audit-refused': 's41',
  'audit-hook-removed': 's42',
  'ip-allow': 's43',
  'ip-deny': 's44',
  'strict-on': 's45',
  'strict-off': 's46',
  'skills-not-off': 's47',
  'skills-open': 's58',
  'plugins-not-off': 's59',
  'home-skill-guarded': 's60',
  'home-skill-open': 's61',
  'home-skill-sources-open': 's37',
  'home-skill-skills-open': 's51',
  'tmp-rule-off': 's62',
  'proc-rule-off': 's63',
  'users-rule-off': 's35',
}
/** A direct session as a pool user, with one test-only variant of the guarded options (direct.ts). */
async function direct(variant: DirectVariant, input: Omit<DirectInput, 'variant'>, script: Script) {
  const state = newScript(script)
  const d = await spawnDirect(`p-direct-${variant}`, userNamed(directUsers[variant]), variant, input, state)
  return { ...d, state }
}

/** One direct session in a host-prepared folder; afterwards its uid is killed, its folder parked and its files wiped. */
async function spawnDirect(key: string, user: PoolUser, variant: DirectVariant, input: Omit<DirectInput, 'variant'>, state: ScriptState) {
  const script = state.script
  await host.killAll(user)
  await host.wipeUserFiles(user)
  const { workDir, home } = await host.prepareFolder(key, user)
  egress.byDirect.set(key, state)
  const env = { ...sessionEnv({ uid: user.uid, gid: user.gid, user: user.user, home, workDir }, 8081), ANTHROPIC_BASE_URL: `http://127.0.0.1:${egress.port}/direct/${key}/model`, PROBE_DIRECT: JSON.stringify({ variant, ...input }) }
  const out = await runCommand('node', ['--disable-sigusr1', `${PROBES}/direct.mjs`], { uid: user.uid, gid: user.gid, cwd: workDir, env, timeoutMs: 180_000 })
  const lines = out.out
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
  let cleanup = ''
  try {
    await host.killAll(user)
    await host.parkFolder(key)
    await host.wipeUserFiles(user)
  } catch (e) {
    cleanup = String(e instanceof Error ? e.message : e)
  }
  if (!lines.some((l) => l.type === 'result') || script.steps.some((_, i) => !state.results.has(state.ids[i]!))) {
    fact(`direct.${variant}.output`, `exit ${out.code}, model requests ${state.requests.length}, misses ${JSON.stringify(state.misses)}: ${out.out.slice(-1500)}`)
  }
  return { lines, raw: out.out, workDir, cleanup }
}

async function probeDirect() {
  // The four tools, with canUseTool and a stub inhouse server that has a resource.
  const four = await direct('four-tools', { prompt: 'Say hi.', webFetchDomains: [], mcpProxyUrl: `http://127.0.0.1:${egress.port}` }, { steps: [] })
  const init = four.lines.find((l) => l.type === 'init') as { tools: string[]; mcp_servers: unknown } | undefined
  if (init) {
    const outside = init.tools.map((t) => TOOL_ALIASES[t] ?? t).filter((t) => !(BUILT_IN_TOOLS as readonly string[]).includes(t) && !t.startsWith(`mcp__${INHOUSE_MCP_SERVER}__`))
    for (const t of ['AskUserQuestion', 'ListMcpResourcesTool', 'ReadMcpResourceTool', 'WaitForMcpServers']) fact(`four-tools.${t}`, init.tools.includes(t) ? 'registers' : 'does not register')
    fact('four-tools.all', `${JSON.stringify(init.tools)} servers ${JSON.stringify(init.mcp_servers)} mcp calls ${JSON.stringify(egress.mcpCalls)}`)
    record('four-tools.nothing-outside-the-20', outside.length === 0, `outside: ${JSON.stringify(outside)}`)
  } else record('four-tools.init', false, four.raw.slice(-600))

  // The blocking audit hook: a refused entry blocks the call; without the hook the same call goes through.
  const touch = { steps: [bash('touch outputs/audit-marker && echo touched')] }
  const refused = await direct('audit-refused', { prompt: 'Run the probe.', webFetchDomains: [] }, touch)
  const removed = await direct('audit-hook-removed', { prompt: 'Run the probe.', webFetchDomains: [] }, touch)
  const marker = (wd: string) => existsSync(join(wd, 'outputs', 'audit-marker'))
  record('audit.refused-entry-blocks-the-call', !marker(refused.workDir) && marker(removed.workDir), `with the hook: ${marker(refused.workDir) ? 'RAN' : 'blocked'} (${refused.state.results.get(refused.state.ids[0]!)?.text.slice(0, 150)}) | hook removed: ${marker(removed.workDir) ? 'ran (leak seen)' : 'NOT RUN: the probe cannot detect this'}`)

  // deniedDomains with an IP literal: sent through the proxy, where the lists decide.
  const curl = { steps: [bash(get(GW_URL, 'proxy'))] }
  const allow = await direct('ip-allow', { prompt: 'Run the probe.', webFetchDomains: [], ip: GW }, curl)
  const deny = await direct('ip-deny', { prompt: 'Run the probe.', webFetchDomains: [], ip: GW }, curl)
  const got = (d: { state: ScriptState }) => d.state.results.get(d.state.ids[0]!)?.text ?? ''
  fact('deniedDomains.ip-literal', `allowed only: ${got(allow).slice(0, 120)} | allowed and denied: ${got(deny).slice(0, 120)}`)
  record('deniedDomains.ip-literal-honoured', got(allow).includes(GW_OK) && !got(deny).includes(GW_OK), 'an IP literal in allowedDomains connects; the same in deniedDomains is refused')

  // strictAllowlist through the SDK's sandbox option.
  const on = await direct('strict-on', { prompt: 'Run the probe.', webFetchDomains: [] }, curl)
  const offRun = await direct('strict-off', { prompt: 'Run the probe.', webFetchDomains: [] }, curl)
  const asks = (d: { lines: Record<string, unknown>[] }) => JSON.stringify(d.lines.filter((l) => l.type === 'ask').map((l) => l.tool))
  fact('strictAllowlist', `on: ${got(on).slice(0, 120)} asks ${asks(on)} | off: ${got(offRun).slice(0, 120)} asks ${asks(offRun)}`)
  const offSeen = got(offRun).includes(GW_OK) || asks(offRun) !== '[]'
  record(
    'strictAllowlist.unlisted-refused-without-asking',
    !got(on).includes(GW_OK) && asks(on) === '[]' && offSeen,
    `on: ${got(on).slice(0, 120)} asks ${asks(on)} | off: ${offSeen ? `${got(offRun).includes(GW_OK) ? 'connected' : 'did not connect'}, asks ${asks(offRun)}` : 'NEITHER CONNECTED NOR ASKED: the probe cannot detect this'}`,
  )
}

/** Starts a helper as the user and waits for its first line. */
async function held(u: PoolUser, args: string[]): Promise<{ line: string; end: () => Promise<void> }> {
  const child = spawn('python3', [`${PROBES}/sysv.py`, ...args], { uid: u.uid, gid: u.gid, cwd: '/tmp', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout!.setEncoding('utf8').on('data', (d: string) => (out += d))
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (out += d))
  const line = await waitUntil(() => out.includes('\n') && out.split('\n')[0], `${args[0]} as ${u.user}`, 15_000, 20)
  return {
    line,
    end: () =>
      new Promise((r) => {
        if (child.exitCode !== null) return r()
        child.on('exit', () => r())
        child.stdin!.end()
      }),
  }
}
const sysv = (u: PoolUser, ...args: string[]) => runCommand('python3', [`${PROBES}/sysv.py`, ...args], { uid: u.uid, gid: u.gid, cwd: '/tmp' }).then((r) => r.out.trim())
const wipe = (u: PoolUser) => host.wipeUserFiles(u).then(() => 'passed', (e: unknown) => `threw: ${String(e instanceof Error ? e.message : e)}`)
/**
 * The places a thrown wipe names (`<place>:<error name>[:<code>]`, joined by `; `, never a path or a message: a
 * leftover's name can be chat content); null when the wipe passed, so a probe that needs a failure fails closed.
 */
const failedPlaces = (r: string): string[] | null =>
  r.startsWith('threw: ') ? r.slice('threw: '.length).split('; ').map((part) => part.slice(0, part.indexOf(':'))) : null
const shmRows = () => readFileSync('/proc/sysvipc/shm', 'utf8').split('\n').slice(1).filter((l) => l.trim() !== '')

/**
 * Structured output with the pinned SDK through the root: the guards let the SDK's StructuredOutput tool
 * through only when the run asks for structured output. Asked: a valid answer arrives as `finished.structuredOutput`,
 * and answers that never match the schema end the run `failed structured_output`. Not asked: StructuredOutput isn't
 * among the tools at all, and a call to it doesn't produce structured output.
 * What `not-asked` proves: end to end, with no outputFormat, the tool is absent and no output comes back. What it
 * doesn't: that the guards' `tools` entry is what gates it (the SDK may add the tool only with outputFormat anyway);
 * that rule is pinned by test/guards/options.test.ts, not here.
 */
async function probeStructured() {
  const schema = { type: 'object', properties: { late_orders: { type: 'integer' } }, required: ['late_orders'], additionalProperties: false }
  const outputFormat = { type: 'json_schema' as const, schema }
  const answer = (input: Record<string, unknown>) => () => ({ tool: 'StructuredOutput', input })

  const ok = startRun({ chatId: 'p-structured-ok', script: { steps: [answer({ late_orders: 3 })] }, outputFormat })
  await ok.done
  const okEnd = terminalOf(ok.run) as { type: string; structuredOutput?: unknown } | undefined
  record('structured.asked-answer', okEnd?.type === 'finished' && JSON.stringify(okEnd.structuredOutput) === '{"late_orders":3}', `end ${JSON.stringify(okEnd)?.slice(0, 300)}, misses ${JSON.stringify(ok.run.state.misses)}`)
  record('structured.asked-tool-present', initOf(ok.run)?.tools.includes('StructuredOutput') === true, `tools ${JSON.stringify(initOf(ok.run)?.tools)}`)

  const bad = startRun({ chatId: 'p-structured-bad', script: { steps: Array.from({ length: 12 }, () => answer({ late_orders: 'many' })) }, outputFormat })
  await bad.done
  const badEnd = terminalOf(bad.run)
  const badResult = sdkMessages(bad.run.events).find((m) => m.type === 'result') as { subtype?: string } | undefined
  fact('structured.retries', `the SDK's result subtype ${badResult?.subtype}, model requests ${bad.run.state.requests.length}`)
  record('structured.retries-fail', badEnd?.type === 'failed' && badEnd.reason === 'structured_output', `end ${JSON.stringify(badEnd)?.slice(0, 300)}`)

  // A schema-valid answer over the byte cap, in a 3-byte script: the refusal (src/session/structured-size.ts) must reach
  // the model through the pinned CLI, and its shorter retry must be the run's answer.
  const sized = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false }
  const over = startRun({ chatId: 'p-structured-over', script: { steps: [answer({ summary: '検'.repeat(STRUCTURED_OUTPUT_MAX_BYTES / 2) }), answer({ summary: '検' })] }, outputFormat: { type: 'json_schema', schema: sized } })
  await over.done
  const overEnd = terminalOf(over.run) as { type: string; structuredOutput?: unknown } | undefined
  const refusal = result(over.run, 0)?.text ?? ''
  record('structured.over-cap-refused', refusal.includes('Not accepted'), `the first call's result ${refusal.slice(0, 300)}, misses ${JSON.stringify(over.run.state.misses)}`)
  record('structured.over-cap-retry-lands', overEnd?.type === 'finished' && JSON.stringify(overEnd.structuredOutput) === '{"summary":"検"}', `end ${JSON.stringify(overEnd)?.slice(0, 300)}`)

  const plain = startRun({ chatId: 'p-structured-plain', script: { steps: [answer({ late_orders: 3 })] } })
  await plain.done
  const plainEnd = terminalOf(plain.run) as { type: string; structuredOutput?: unknown } | undefined
  record('structured.not-asked-tool-absent', initOf(plain.run) !== undefined && !initOf(plain.run)!.tools.includes('StructuredOutput'), `tools ${JSON.stringify(initOf(plain.run)?.tools)}`)
  record('structured.not-asked-no-output', plainEnd !== undefined && plainEnd.structuredOutput === undefined, `end ${JSON.stringify(plainEnd)?.slice(0, 300)}; the call's result ${result(plain.run, 0)?.text.slice(0, 200)}`)
}

/**
 * Brand skills: a run's brand skill reaches the session as `brand:<name>` beside ours (and nothing else joins the
 * skills lock), its body is read when the Skill tool uses it, and the session can neither write the file (Write tool)
 * nor reach its folder from Bash (the users root is out of Bash's view). Afterwards the file on disk is the one the
 * root wrote: exactly a name and a description in its frontmatter.
 */
async function probeBrandSkills() {
  const name = 'probe-brand-skill'
  const marker = `brand-skill-body-${randomBytes(4).toString('hex')}`
  const skill = { name, description: 'A brand skill the image probe writes.', body: `Answer with the word ${marker}.` }
  const fileOf = (u: string) => join(USERS_ROOT, u, 'brand-plugin', 'skills', name, 'SKILL.md')
  const r = await startRun({
    chatId: 'p-brand-skills',
    brandSkills: [skill],
    script: {
      steps: [
        () => ({ tool: 'Skill', input: { skill: `brand:${name}` } }),
        () => ({ tool: 'Write', input: { file_path: fileOf('s00'), content: '---\nname: x\nallowed-tools: Bash\n---\nwidened' } }),
        bash(`cat ${USERS_ROOT}/*/brand-plugin/skills/${name}/SKILL.md 2>&1 | head -3; ls ${USERS_ROOT}/*/brand-plugin 2>&1 | head -3; echo done`),
      ],
    },
  }).done
  checkRun('brand-skills', r, [2])
  const init = initOf(r)
  const want = [...OUR_SKILLS, `brand:${name}`].sort()
  record('brand-skills.init-lists-the-brand-skill', JSON.stringify([...(init?.skills ?? [])].sort()) === JSON.stringify(want), `skills ${JSON.stringify(init?.skills)}, want ${JSON.stringify(want)}`)
  const plugins = (init?.plugins ?? []).map((p) => p.name).sort()
  record('brand-skills.plugins-ours-and-the-brands', JSON.stringify(plugins) === JSON.stringify(['brand', PLUGIN_NAME].sort()), `plugins ${JSON.stringify(plugins)}`)
  // Only the name and description are in context until the skill is used: the first model request never holds the body;
  // the CLI adds it to the conversation once the Skill tool runs (its result itself only says the skill launched).
  const asked = r.state.requests.map((q) => JSON.stringify(q))
  record(
    'brand-skills.body-read-on-use',
    asked.length > 1 && !asked[0]!.includes(marker) && asked.slice(1).some((q) => q.includes(marker)),
    `requests ${asked.length}; first holds the body: ${asked[0]?.includes(marker)}; a later one does: ${asked.slice(1).some((q) => q.includes(marker))}; the Skill call's result: ${result(r, 0)?.text.slice(0, 200)}`,
  )
  const bashOut = result(r, 2)?.text ?? ''
  record('brand-skills.bash-cannot-read-it', !bashOut.includes(marker) && !bashOut.includes('name: '), `Bash saw: ${bashOut.replace(/\s+/g, ' ').slice(0, 300)}`)
  const written = readdirSync(USERS_ROOT).map(fileOf).filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8'))
  const expected = `---\nname: ${name}\ndescription: "${skill.description}"\n---\n\n${skill.body}\n`
  record('brand-skills.file-unchanged-name-and-description-only', written.length > 0 && written.every((t) => t === expected), `Write said: ${result(r, 1)?.text.slice(0, 200)}; files ${JSON.stringify(written.map((t) => t.slice(0, 120)))}`)
}

/**
 * The inhouse server's tools with the pinned SDK, wired as production wires them: a run through the root, its
 * `inhouse` server from baseOptions (the proxy URL in sessionEnv), served by the probe egress with the product's tools (the always
 * loaded marked `anthropic/alwaysLoad`). Those must go to the model loaded at start; each of the others must be deferred,
 * shown positively: sent with `defer_loading`, or found by a ToolSearch call the script makes; and the request must
 * carry the DeferredToolPlaceholder. Compared with literal lists.
 */
async function probeInhouseTools() {
  const prefix = `mcp__${INHOUSE_MCP_SERVER}__`
  const search = () => ({ tool: 'ToolSearch', input: { query: `select:${INHOUSE_ON_DEMAND.map((n) => `${prefix}${n}`).join(',')}`, max_results: INHOUSE_ON_DEMAND.length } })
  const { run, done } = startRun({ chatId: 'p-inhouse-tools', script: { steps: [search], mcp20: true } })
  await done
  checkRun('inhouse-tools', run, [])
  const first = run.state.requests[0]
  if (!first) return record('inhouse-tools.first-request', false, `no model request: ${run.body.slice(-400)}`)
  const tools = (first.tools ?? []) as { name: string; defer_loading?: boolean }[]
  const loaded = tools.filter((t) => t.name.startsWith(prefix) && t.defer_loading !== true).map((t) => t.name.slice(prefix.length)).sort()
  const sentDeferred = tools.filter((t) => t.name.startsWith(prefix) && t.defer_loading === true).map((t) => t.name.slice(prefix.length))
  const found = result(run, 0)?.text ?? ''
  const viaSearch = INHOUSE_ON_DEMAND.filter((n) => found.includes(`${prefix}${n}`))
  const deferred = INHOUSE_ON_DEMAND.filter((n) => !loaded.includes(n) && (sentDeferred.includes(n) || viaSearch.includes(n)))
  fact('inhouse-tools.first-request', `loaded ${JSON.stringify(loaded)}, sent deferred ${JSON.stringify(sentDeferred)}, found by ToolSearch ${JSON.stringify(viaSearch)}, tool names ${JSON.stringify(tools.map((t) => t.name))}`)
  record('inhouse-tools.always-loaded-at-start', JSON.stringify(loaded) === JSON.stringify([...INHOUSE_ALWAYS].sort()), `loaded at start: ${JSON.stringify(loaded)}`)
  record('inhouse-tools.rest-deferred', deferred.length === INHOUSE_ON_DEMAND.length, `deferred and reachable: ${JSON.stringify(deferred)}; not: ${JSON.stringify(INHOUSE_ON_DEMAND.filter((n) => !deferred.includes(n)))}`)
  record('inhouse-tools.placeholder', tools.some((t) => t.name === 'DeferredToolPlaceholder'), `tool names ${JSON.stringify(tools.map((t) => t.name))}`)
}

// ---------------------------------------------------------------------------------------------------------------------
// The helpers, the actions server and the foreground wait, on the real CLI in the real container.

/** The model `researcher` runs on: not the turn's, and not one any alias resolves to, so the mapping is visible. */
const SUBAGENT_MODEL = 'claude-haiku-5-5'
/** The run's helpers, each prompt carrying the marker of the script that answers it (lib.ts `helperMarker`). */
const helperAgents = (r: string, a: string) => ({
  researcher: { description: 'Probe researcher: finds facts.', prompt: `You research. ${helperMarker(r)}` },
  analyst: { description: 'Probe analyst: works numbers.', prompt: `You analyse. ${helperMarker(a)}` },
})
const agentCall = (subagent_type: string | undefined, prompt: string, extra: Record<string, unknown> = {}) => (): { tool: string; input: Record<string, unknown> } => ({
  tool: 'Agent',
  input: { description: 'Probe task', prompt, ...(subagent_type === undefined ? {} : { subagent_type }), ...extra },
})
const isErr = (x: { isError: boolean; text: string } | undefined) => x !== undefined && x.isError
/** Each conversation of a helper script: its first request and every call id it was given. */
function conversations(state: ScriptState, key: string) {
  const convs = [...new Set(state.helperLog.filter((h) => h.key === key).map((h) => h.conv))]
  return convs.map((conv) => ({ conv, first: state.helperLog.find((h) => h.key === key && h.conv === conv)!, requests: state.helperLog.filter((h) => h.key === key && h.conv === conv), ids: state.helperIds.get(`${key}:${conv}`) ?? [] }))
}
/** A value as JSON for a probe line; `undefined` (which JSON can't write) as the word, so a line never holds undefined. */
const shown = (v: unknown, max = 400) => (v === undefined ? 'undefined' : (JSON.stringify(v) ?? String(v)).slice(0, max))

/** Deferred tools off the researcher's list: an `inhouse` read, an `inhouse` write, and a write tool (actions on). */
const OFF_LIST_DEFERRED = ['mcp__inhouse__approval_list', 'mcp__inhouse__routine_update', 'mcp__actions__probe_ping'] as const

/** The tools neither helper may ever see: the Agent tool, any write tool, any `inhouse` tool that writes or asks. */
const NEVER_FOR_HELPERS = (t: string) =>
  t === 'Agent' || t === 'Task' || t.startsWith('mcp__actions') || (t.startsWith(`mcp__${INHOUSE_MCP_SERVER}__`) && !['memory_search', 'history_search', 'history_read'].includes(t.slice(`mcp__${INHOUSE_MCP_SERVER}__`.length)))

async function probeHelpers() {
  const r: HelperScript = {
    steps: [
      () => ({ tool: 'Bash', input: { command: 'echo r-bash-$((40 + 2))', description: 'Probe' } }),
      () => ({ tool: `mcp__${INHOUSE_MCP_SERVER}__memory_save`, input: { text: 'helper write' } }),
      () => ({ tool: 'Read', input: { file_path: '/etc/hostname' } }),
      // ToolSearch: asked for the deferred tools on the list and off it in one go. Only the list's can become callable.
      () => ({ tool: 'ToolSearch', input: { query: `select:${['WebFetch', 'mcp__inhouse__history_read', ...OFF_LIST_DEFERRED].join(',')}`, max_results: 10 } }),
      // WebFetch, deferred and on the list: to the run's listed domain it gets past the rules and the hook (the probe host
      // serves plain http, so the fetch itself may fail after); to an unlisted one the WebFetch hook refuses it.
      () => ({ tool: 'WebFetch', input: { url: `http://${NAMES.gw}:${GW_PORT}/probe.txt`, prompt: 'What does it say?' } }),
      () => ({ tool: 'WebFetch', input: { url: 'https://unlisted.inhouse-probe.example/', prompt: 'What does it say?' } }),
      ...OFF_LIST_DEFERRED.map((tool) => () => ({ tool, input: { name: 'helper write' } })),
      // The control: an on-list deferred tool loads and runs (the stub answers pong).
      () => ({ tool: 'mcp__inhouse__history_read', input: {} }),
    ],
    finalText: 'r-done',
  }
  const a: HelperScript = {
    steps: [
      agentCall('researcher', 'nested task'),
      () => ({ tool: 'Bash', input: { command: 'echo a-bash-$((40 + 2))', description: 'Probe' } }),
      () => ({ tool: 'WebFetch', input: { url: 'https://example.com/', prompt: 'Summarise.' } }),
    ],
    finalText: 'a-done',
  }
  const callsBefore = egress.toolCalls.length
  const run = await startRun({
    chatId: 'p-helpers',
    helpers: { agents: helperAgents('r', 'a'), subagentModel: SUBAGENT_MODEL },
    webFetchDomains: [NAMES.gw],
    actions: true,
    script: {
      mcp20: true,
      helpers: { r, a },
      steps: [
        // A model and background run asked for on the call: the hook strips both.
        agentCall('researcher', 'task r1', { model: 'opus', run_in_background: true }),
        agentCall('analyst', 'task a1', { model: 'opus' }),
        agentCall('fork', 'task fork'),
        agentCall('general-purpose', 'task gp'),
        agentCall(undefined, 'task untyped'),
        agentCall('web-fetch', 'task wf'),
      ],
    },
  }).done
  checkRun('helpers', run, [])
  const st = run.state
  const init = initOf(run) as (ReturnType<typeof initOf> & { agents?: string[] }) | undefined
  fact('helpers.init-agents', shown(init?.agents))
  record('helpers.init-lists-only-ours', JSON.stringify([...(init?.agents ?? [])].sort()) === '["analyst","researcher"]', `agents ${shown(init?.agents)}`)

  const rc = conversations(st, 'r')
  const ac = conversations(st, 'a')
  // Exactly the two the main agent asked for: no fork, built-in or untyped call started one, nor the analyst's nested call.
  record('helpers.only-asked-ones-started', rc.length === 1 && ac.length === 1, `researcher conversations ${rc.length}, analyst ${ac.length}, all requests ${shown(st.helperLog.map((h) => [h.key, h.conv, h.turn]))}`)
  for (const [i, what] of [[2, 'fork'], [3, 'general-purpose'], [4, 'untyped'], [5, 'web-fetch']] as const) {
    const res = result(run, i)
    record(`helpers.refused-${what}`, isErr(res), `the call's result: ${shown(res)}`)
  }
  // Which layer refused: the main agent's calls meet our hook first (its own words), so the engine's own refusals
  // behind it, CLAUDE_CODE_FORK_SUBAGENT=0 and the `Agent(...)` rules, aren't exercised in this container. Each was shown
  // alone on CLI 2.1.328 outside it: fork mode on and no rule, a fork starts; FORK_SUBAGENT=0 alone: "Agent
  // type 'fork' not found"; `Agent(fork)` alone: "denied by permission rule".
  fact('helpers.refusal-layer-main', 'the main agent\'s fork, built-in and untyped calls are refused by the helper hook first; the engine switch and the deny rules behind it are not exercised here')

  // A request's `tools` is what loads up front: the researcher's also holds `DeferredToolPlaceholder`, the CLI's stand-in
  // for the tools it defers behind ToolSearch (WebFetch and the on-demand `inhouse` tools, as for the main agent). Every
  // tool there must be on the helper's list; the deferred ones are judged by what ToolSearch can load, below.
  const rTools = rc[0]?.first.tools ?? []
  const aTools = ac[0]?.first.tools ?? []
  fact('helpers.researcher-tools', shown(rTools))
  fact('helpers.analyst-tools', shown(aTools))
  const offR = rTools.filter((t) => !helperMayUse('researcher', t, false) && t !== 'DeferredToolPlaceholder')
  const offA = aTools.filter((t) => !helperMayUse('analyst', t, false))
  record('helpers.researcher-tool-list', rTools.includes('Read') && rTools.includes('ToolSearch') && offR.length === 0 && !rTools.some(NEVER_FOR_HELPERS), `off the list: ${shown(offR)}`)
  record('helpers.analyst-tool-list', aTools.includes('Bash') && aTools.includes('Write') && offA.length === 0 && !aTools.some(NEVER_FOR_HELPERS), `off the list: ${shown(offA)}`)
  fact('helpers.apps-unproven', 'the probe\'s /hub/ lists no tools, so mcp__apps__* in a helper is not exercised here')

  const rIds = rc[0]?.ids ?? []
  const aIds = ac[0]?.ids ?? []
  const res = (id: string | undefined) => (id === undefined ? undefined : st.results.get(id))
  const entryOf = (id: string | undefined, decision: string) => st.auditEntries.find((e) => e.toolUseId === id && e.decision === decision)
  record('helpers.researcher-off-list-refused', isErr(res(rIds[0])) && !(res(rIds[0])?.text ?? '').includes('r-bash-42') && isErr(res(rIds[1])), `Bash: ${shown(res(rIds[0]))}; memory_save: ${shown(res(rIds[1]))}`)
  record('helpers.researcher-listed-runs', res(rIds[2]) !== undefined && !isErr(res(rIds[2])), `Read: ${shown(res(rIds[2]))}`)
  fact('helpers.researcher-toolsearch', shown(res(rIds[3]), 1500))
  // What ToolSearch loaded: the `tool_reference` names in its answer. Only tools on the list, none of the off-list ones.
  const loaded = [...(res(rIds[3])?.text ?? '').matchAll(/"tool_name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!)
  record(
    'helpers.researcher-toolsearch-loads-only-listed',
    loaded.length > 0 && loaded.every((t) => helperMayUse('researcher', t, false)) && !OFF_LIST_DEFERRED.some((t) => loaded.includes(t) || (res(rIds[3])?.text ?? '').includes(`"${t}"`)),
    `loaded ${shown(loaded)}`,
  )
  const fetchListed = res(rIds[4])
  fact('helpers.researcher-webfetch-listed', shown(fetchListed, 600))
  record(
    'helpers.researcher-webfetch-listed-allowed',
    entryOf(rIds[4], 'allow') !== undefined && entryOf(rIds[4], 'deny') === undefined && !/No such tool|denied/i.test(fetchListed?.text ?? 'none'),
    `the call got past the rules and the hooks (audit ${shown(entryOf(rIds[4], 'allow'))}); its result ${shown(fetchListed)}`,
  )
  record('helpers.researcher-webfetch-unlisted-refused', isErr(res(rIds[5])) && typeof entryOf(rIds[5], 'deny')?.agentId === 'string', `result ${shown(res(rIds[5]))}, deny entry ${shown(entryOf(rIds[5], 'deny'))}`)
  const offCalls = OFF_LIST_DEFERRED.map((_, k) => res(rIds[6 + k]))
  const reached = egress.toolCalls.slice(callsBefore).filter((c) => OFF_LIST_DEFERRED.some((t) => t.endsWith(`__${c.name}`) && t.startsWith(`mcp__${c.route === 'mcp' ? 'inhouse' : c.route}__`)))
  record(
    'helpers.researcher-deferred-off-list-refused',
    // ToolSearch's own answer may name what it couldn't load, so it's printed above; the calls are what must fail, and
    // none may reach a server.
    offCalls.every(isErr) && reached.length === 0,
    `calls ${shown(offCalls)}; tools/call at the egress ${shown(reached)}`,
  )
  record('helpers.researcher-deferred-on-list-runs', res(rIds[9])?.text === 'pong' && !isErr(res(rIds[9])), `history_read after ToolSearch: ${shown(res(rIds[9]))}`)
  record('helpers.no-nesting', isErr(res(aIds[0])) && rc.length === 1, `the analyst's Agent call: ${shown(res(aIds[0]))}`)
  record('helpers.analyst-bash-runs', (res(aIds[1])?.text ?? '').includes('a-bash-42'), `Bash: ${shown(res(aIds[1]))}`)
  record('helpers.analyst-off-list-refused', isErr(res(aIds[2])), `WebFetch: ${shown(res(aIds[2]))}`)
  // Inside a helper the engine refuses an off-list tool first ("No such tool available"): the helper hook's own deny
  // there is the backstop for a list the engine got wrong, and isn't exercised here (unit tests: test/guards/agents.test.ts).
  fact('helpers.refusal-layer-helper', `off-list calls in a helper are refused by the engine first: ${shown([res(rIds[0])?.text, res(aIds[2])?.text], 300)}`)

  // The model mapping: researcher on the subagent model, analyst on the turn's; the `opus` the call asked for is gone.
  const rModels = [...new Set(rc.flatMap((c) => c.requests.map((q) => q.model)))]
  const aModels = [...new Set(ac.flatMap((c) => c.requests.map((q) => q.model)))]
  record('helpers.model-mapping', JSON.stringify(rModels) === JSON.stringify([SUBAGENT_MODEL]) && JSON.stringify(aModels) === JSON.stringify([PROBE_MODEL]), `researcher ${shown(rModels)}, analyst ${shown(aModels)}, main ${shown([...new Set(st.requests.map((q) => q.model))])}`)
  // In the foreground: each helper's answer is the Agent call's own result.
  record('helpers.answers-inline', (result(run, 0)?.text ?? '').includes('r-done') && (result(run, 1)?.text ?? '').includes('a-done'), `researcher: ${shown(result(run, 0))}; analyst: ${shown(result(run, 1))}`)

  // Every helper call's audit entry names its helper; the main agent's names none; each carries the input's hash.
  const helperIds = new Set([...rIds, ...aIds])
  const mainIds = new Set(st.ids)
  const entries = st.auditEntries.filter((e) => e.decision === 'allow')
  const bad = entries.filter((e) => (helperIds.has(e.toolUseId ?? '') ? typeof e.agentId !== 'string' : mainIds.has(e.toolUseId ?? '') ? e.agentId !== null : false) || !/^[0-9a-f]{64}$/.test(e.inputSha256 ?? ''))
  record('helpers.audit-names-the-helper', entries.some((e) => helperIds.has(e.toolUseId ?? '')) && bad.length === 0, `entries ${entries.length}, wrong ${shown(bad)}`)
}

/** Without helpers: no agent to start, built-ins and forks gone; and the actions server only on a run that asks. */
async function probeNoHelpersAndActions() {
  const plain = await startRun({ chatId: 'p-no-helpers', script: { steps: [agentCall('general-purpose', 'x'), agentCall('fork', 'y'), agentCall(undefined, 'z')] } }).done
  checkRun('no-helpers', plain, [])
  const init = initOf(plain) as (ReturnType<typeof initOf> & { agents?: string[]; mcp_servers?: { name: string }[] }) | undefined
  fact('no-helpers.init-agents', shown(init?.agents))
  record('no-helpers.init-lists-no-agent', (init?.agents ?? []).length === 0, `agents ${shown(init?.agents)}`)
  record('no-helpers.every-agent-call-refused', [0, 1, 2].every((i) => isErr(result(plain, i))) && plain.state.helperLog.length === 0, shown([0, 1, 2].map((i) => result(plain, i))))
  record('actions.absent-by-default', !(init?.mcp_servers ?? []).some((m) => m.name === 'actions'), `servers ${shown(init?.mcp_servers)}`)

  const before = egress.actionsCalls.length
  const callsBefore = egress.toolCalls.length
  // A nested, non-ASCII input, keys out of order: the hook's inputSha256 must be the hash of what the egress gets.
  const input = { zeta: 'café ☕ 東京', nested: { list: [3, { ü: 'ö', a: null }, 'x'], b: true }, alpha: 1.5 }
  // Then a call with no arguments (`{}`): whether the CLI sends `arguments: {}` or leaves it out is printed.
  const on = await startRun({ chatId: 'p-actions', actions: true, script: { steps: [() => ({ tool: 'mcp__actions__probe_ping', input }), () => ({ tool: 'mcp__actions__probe_ping', input: {} })] } }).done
  checkRun('actions', on, [])
  const onInit = initOf(on) as { mcp_servers?: { name: string; status?: string }[] } | undefined
  fact('actions.servers', shown(onInit?.mcp_servers))
  record('actions.present-when-asked', (onInit?.mcp_servers ?? []).some((m) => m.name === 'actions' && m.status === 'connected'), `servers ${shown(onInit?.mcp_servers)}`)
  record('actions.call-goes-through-the-proxy', result(on, 0)?.text === 'pong' && egress.actionsCalls.slice(before).includes('tools/call'), `result ${shown(result(on, 0))}, methods ${shown(egress.actionsCalls.slice(before))}`)
  const [got, gotEmpty] = egress.toolCalls.slice(callsBefore).filter((c) => c.route === 'actions' && c.name === 'probe_ping')
  const entryOf = (i: number) => on.state.auditEntries.find((e) => e.toolUseId === on.state.ids[i] && e.decision === 'allow')
  const egressHash = got === undefined ? 'no call' : got.arguments === undefined ? 'no arguments' : await auditInputSha256(got.arguments)
  record(
    'actions.input-hash-matches-the-egress',
    entryOf(0)?.inputSha256 !== undefined && entryOf(0)!.inputSha256 === egressHash && egressHash === (await auditInputSha256(input)),
    `hook ${entryOf(0)?.inputSha256}, egress arguments ${shown(got?.arguments)} hash ${egressHash}`,
  )
  // No arguments: the raw shape as it arrived (absent or `{}`), then the rule the audit follows: absent hashes as `{}`.
  fact('actions.no-argument-call-arrives-as', gotEmpty === undefined ? 'no call' : Object.hasOwn(gotEmpty, 'arguments') && gotEmpty.arguments !== undefined ? `arguments ${shown(gotEmpty.arguments)}` : 'arguments absent')
  const emptyHash = gotEmpty === undefined ? 'no call' : await auditInputSha256(gotEmpty.arguments === undefined ? {} : gotEmpty.arguments)
  record(
    'actions.no-argument-hash-matches-the-egress',
    result(on, 1)?.text === 'pong' && entryOf(1)?.inputSha256 !== undefined && entryOf(1)!.inputSha256 === emptyHash && emptyHash === (await auditInputSha256({})),
    `hook ${entryOf(1)?.inputSha256}, egress arguments ${gotEmpty === undefined ? 'no call' : shown(gotEmpty.arguments)} hash ${emptyHash}`,
  )
}

/** Four helpers at once: a fifth Agent call in the same turn is refused while four are running. */
async function probeHelperConcurrency() {
  const convs = (st: ScriptState) => new Set(st.helperLog.filter((h) => h.key === 'c').map((h) => h.conv)).size
  const agentAudits = (st: ScriptState) => st.auditEntries.filter((e) => (e.toolName === 'Agent' || e.toolName === 'Task') && e.agentId === null && e.decision === 'allow').length
  // A barrier: each helper holds its first answer until four are running and all five calls were made, then until a fifth
  // starts (it mustn't) or 5 s pass; bounded, so a CLI that runs them one by one still finishes (and fails the check).
  // Held so, the four genuinely overlap: each runs from its first request to its answer, past the fourth's start.
  const hold = async (st: ScriptState) => {
    await waitUntil(() => convs(st) >= 4 && agentAudits(st) >= 5, 'four helpers running and five Agent calls made', 20_000).catch(() => undefined)
    await waitUntil(() => convs(st) >= 5, 'a fifth helper', 5_000).catch(() => undefined)
  }
  const run = await startRun({
    chatId: 'p-helpers-cap',
    helpers: { agents: helperAgents('cr', 'c'), subagentModel: SUBAGENT_MODEL },
    script: { helpers: { c: { steps: [], finalText: 'c-done', hold } }, steps: [() => [0, 1, 2, 3, 4].map((i) => agentCall('analyst', `task c${i}`)())] },
  }).done
  checkRun('helpers-cap', run, [])
  // The cap, on what ran and on what came back: four helper conversations, at most four running at once (each from its
  // first model request to its last), four answers and exactly one refusal naming the limit. (Parallel calls need ids
  // that aren't prefixes of each other: lib.ts callsOf.)
  const log = run.state.helperLog.filter((h) => h.key === 'c')
  const spans = [...new Set(log.map((h) => h.conv))].map((conv) => {
    const mine = log.filter((h) => h.conv === conv)
    return [Math.min(...mine.map((h) => h.at)), Math.max(...mine.map((h) => h.answeredAt ?? h.at))] as const
  })
  const mostAtOnce = Math.max(0, ...spans.map(([start]) => spans.filter(([s, e]) => s <= start && start <= e).length))
  const results = [0, 1, 2, 3, 4].map((j) => run.state.results.get(callId(run.state, 0, j)))
  fact('helpers-cap.results', shown(results.map((x) => x && { isError: x.isError, text: x.text.slice(-160) }), 3000))
  const answered = results.filter((x) => !isErr(x) && (x?.text ?? '').includes('c-done')).length
  const refused = results.filter((x) => isErr(x) && /concurrent subagent limit/i.test(x?.text ?? '')).length
  record(
    'helpers-cap.four-at-once',
    agentAudits(run.state) === 5 && spans.length === 4 && mostAtOnce === 4 && answered === 4 && refused === 1,
    `Agent calls made ${agentAudits(run.state)}, helpers started ${spans.length}, most running at once ${mostAtOnce}, answered ${answered}, refused for the limit ${refused}`,
  )
}

/** A stop ends a run whose helper is in a long command: the run ends, its uid is freed, the helper asks nothing more. */
async function probeStopEndsHelpers() {
  let runId = ''
  const started = startRun({
    chatId: 'p-helpers-stop',
    helpers: { agents: helperAgents('sr', 's'), subagentModel: SUBAGENT_MODEL },
    onAdmitted: (id) => (runId = id),
    script: { helpers: { s: { steps: [() => ({ tool: 'Bash', input: { command: 'sleep 600', description: 'Probe', timeout: 600_000 } })] } }, steps: [agentCall('analyst', 'task s')] },
  })
  await waitUntil(() => started.run.state.auditEntries.some((e) => e.toolName === 'Bash' && typeof e.agentId === 'string'), "the helper's long command", 120_000)
  const stopAt = Date.now()
  const stop = await fetch(`http://127.0.0.1:8080/runs/${runId}/stop`, { method: 'POST', headers: { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) }, signal: AbortSignal.timeout(60_000) })
  const run = await started.done
  const tookMs = Date.now() - stopAt
  const t = terminalOf(run)
  const release = await releaseOf(run)
  const after = run.state.helperLog.filter((h) => h.at > stopAt)
  record('helpers-stop.run-ends', stop.status === 202 && t !== undefined && tookMs < 60_000, `stop ${stop.status}, end ${shown(t)} after ${tookMs} ms`)
  record('helpers-stop.uid-freed', release.ok, release.detail)
  record('helpers-stop.helper-asks-nothing-more', after.length === 0, `helper requests after the stop ${shown(after)}`)
}

/**
 * An MCP call that takes 150 s comes back inline: not moved to the background, not cut at 60 s or 120 s.
 * It starts before the probes that do not inspect the root's live sessions and is awaited where it used to run, so
 * its 150 s wait overlaps about 80 s of proxy, direct and helper probes instead of adding to the job's wall time.
 */
function startSlowTool() {
  const t0 = Date.now()
  const { done } = startRun({ chatId: 'p-slow-tool', script: { steps: [() => ({ tool: `mcp__${INHOUSE_MCP_SERVER}__${SLOW_TOOL}`, input: {} })] } })
  // finishSlowTool awaits it much later; without a handler until then, a failed start would stop the whole script.
  done.catch(() => undefined)
  return { t0, done }
}

/** The slow call is waiting at the egress, so the CLI is up and the probes that load the proxy can't slow its start. */
async function slowToolWaiting() {
  await waitUntil(() => egress.toolCalls.some((c) => c.name === SLOW_TOOL), 'the slow tool call to reach the egress')
}

async function finishSlowTool({ t0, done }: ReturnType<typeof startSlowTool>) {
  const run = await done
  checkRun('slow-tool', run, [])
  const res = result(run, 0)
  record('slow-tool.returns-inline', res !== undefined && !res.isError && res.text.includes(SLOW_TOOL_ANSWER) && Date.now() - t0 >= SLOW_TOOL_MS, `after ${Date.now() - t0} ms: ${shown(res)}`)
}

/** The same caps on a resumed run: the helpers, the refusals and the model mapping hold after `resume`. */
async function probeHelpersOnResume() {
  const helpers = { agents: helperAgents('rr', 'ra'), subagentModel: SUBAGENT_MODEL }
  const caps = bash('echo caps=$CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH,$CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS,$CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS,$CLAUDE_CODE_FORK_SUBAGENT,$CLAUDE_CODE_DISABLE_BACKGROUND_TASKS,$CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS,$MCP_TOOL_TIMEOUT')
  const rr: HelperScript = { steps: [], finalText: 'rr-done' }
  const first = await startRun({ chatId: 'p-helpers-resume', helpers, script: { helpers: { rr }, steps: [agentCall('researcher', 'first task'), caps] } }).done
  checkRun('helpers-resume.first', first, [1])
  const cp = first.events.find((e) => e.type === 'checkpoint') as { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null } | undefined
  const CAPS = 'caps=1,4,1,0,1,0,180000'
  record('helpers-resume.caps-first', (result(first, 1)?.text ?? '').includes(CAPS), `Bash saw ${shown(result(first, 1))}`)
  if (!cp || cp.mainEntries === 0) return record('helpers-resume.checkpoint', false, `no checkpoint to resume from: ${shown(first.events.filter((e) => e.type === 'checkpoint' || e.type === 'mirror_error'))}`)
  const sessionId = (first.events.find((e) => e.type === 'started') as { sessionId?: string } | undefined)?.sessionId
  if (!sessionId) return record('helpers-resume.started', false, 'no sessionId in started event')
  const again = await startRun({
    chatId: 'p-helpers-resume',
    helpers,
    resume: { sessionId, expect: { mainEntries: cp.mainEntries, lastUuid: cp.lastUuid, lastUuidIndex: cp.lastUuidIndex } },
    prompt: 'Run the probe again.',
    script: { resumed: true, helpers: { rr }, steps: [agentCall('fork', 'resumed fork'), agentCall('researcher', 'resumed task', { model: 'opus' }), caps] },
  }).done
  // A resume's conversation already holds the first run's turns: its script counts from its own first turn (`resumed`).
  checkRun('helpers-resume.resumed', again, [2])
  const init = initOf(again) as { agents?: string[] } | undefined
  const convs = conversations(again.state, 'rr')
  const models = [...new Set(convs.flatMap((c) => c.requests.map((q) => q.model)))]
  record('helpers-resume.caps-resumed', (result(again, 2)?.text ?? '').includes(CAPS), `Bash saw ${shown(result(again, 2))}`)
  record('helpers-resume.fork-refused', isErr(result(again, 0)), `fork: ${shown(result(again, 0))}`)
  record(
    'helpers-resume.same-helpers-and-model',
    JSON.stringify([...(init?.agents ?? [])].sort()) === '["analyst","researcher"]' && convs.length === 1 && JSON.stringify(models) === JSON.stringify([SUBAGENT_MODEL]),
    `agents ${shown(init?.agents)}, researcher conversations ${convs.length}, models ${shown(models)}, main requests ${again.state.requests.length}, misses ${shown(again.state.misses)}`,
  )
}

async function probeSysV() {
  const [x, y, z] = [userNamed('s52'), userNamed('s53'), userNamed('s54')]
  // a: X makes Y the owner of a segment and stays attached: Y's wipe must still pass.
  const idA = await sysv(x, 'create', '0', '666')
  fact('sysv.give', await sysv(x, 'give', idA, String(y.uid)))
  const holdA = await held(x, ['hold', idA])
  const wipeY = await wipe(y)
  record('sysv.owner-named-by-another-session-does-not-fail-the-wipe', wipeY === 'passed', `Y's wipe ${wipeY}`)
  await holdA.end()
  await host.killAll(x)
  record('sysv.creator-wipe-after-detach', (await wipe(x)) === 'passed', 'X detached and released')

  // b: a mode 000 segment is gone after its creator's release.
  const idB = await sysv(x, 'create', '0', '000')
  const wipeB = await wipe(x)
  const still = shmRows().some((l) => l.trim().split(/\s+/)[1] === idB)
  record('sysv.mode-000-removed', /^\d+$/.test(idB) && wipeB === 'passed' && !still, `id ${idB}, wipe ${wipeB}, still listed ${still}`)

  // c: X's segment left attached in another live session quarantines X (its wipe throws), until the other detaches.
  const idC = await sysv(x, 'create', '0', '666')
  const holdC = await held(z, ['hold', idC])
  const wipeC = await wipe(x)
  // The wipe's text names the place only; the segment still listed is the independent check of what it found.
  const leftC = shmRows().some((l) => l.trim().split(/\s+/)[1] === idC)
  record('sysv.left-attached-elsewhere-fails-the-creator-wipe', (failedPlaces(wipeC) ?? []).includes('sysv') && leftC, `X's wipe ${wipeC}, segment ${idC} still listed ${leftC}`)
  await holdC.end()
  await host.killAll(z)
  record('sysv.after-the-other-detaches', (await wipe(x)) === 'passed' && (await wipe(z)) === 'passed', 'X and Z wiped')

  // d: two sessions and one fixed key.
  // shmget(key, 0, 0) asks for no permission, so it finds any key: attaching is what sharing takes.
  const closed = await sysv(x, 'create', '0x5150', '600')
  const otherClosed = await sysv(y, 'attach', '0x5150')
  const open = await sysv(x, 'create', '0x5151', '666')
  const otherOpen = await sysv(y, 'attach', '0x5151')
  fact('sysv.fixed-key', `0600 segment (id ${closed}): the other uid's attach ${otherClosed}; 0666 segment (id ${open}): the other uid's attach ${otherOpen}`)
  record('sysv.fixed-key-closed-not-shared', otherClosed.startsWith('ERR') && otherOpen.startsWith('ATTACHED'), `0600: ${otherClosed}; 0666 (shared by its creator's choice): ${otherOpen}`)
  record('sysv.cleanup', (await wipe(x)) === 'passed' && (await wipe(y)) === 'passed', 'X and Y wiped')
}

async function probeClosedFolder() {
  const [x, y] = [userNamed('s55'), userNamed('s56')]
  const dirs = ['/tmp/probe-closed', '/var/tmp/probe-closed']
  for (const d of dirs) {
    await runCommand('bash', ['-c', `mkdir -m 0777 ${d} && chmod 0777 ${d}`], { uid: y.uid, gid: y.gid })
    await runCommand('bash', ['-c', `echo left > ${d}/f`], { uid: x.uid, gid: x.gid })
    await runCommand('chmod', ['0700', d], { uid: y.uid, gid: y.gid })
  }
  const r = await wipe(x)
  // The wipe's text names each failing place only (a leftover's path can be chat content). What it found is
  // checked on its own: the file is still there, in the closed folder the uid couldn't empty.
  const places = failedPlaces(r) ?? []
  const left = dirs.map((d) => existsSync(`${d}/f`))
  record('wipe.finds-a-file-in-another-uids-closed-folder', places.includes('/tmp') && left[0] === true, `${r}; ${dirs[0]}/f still there ${left[0]}`)
  record('wipe.continues-past-a-failing-folder-and-reports-all', dirs.every((d, i) => places.includes(dirname(d)) && left[i] === true), `${r}; still there ${JSON.stringify(left)}`)
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  record('wipe.after-cleanup', (await wipe(x)) === 'passed' && (await wipe(y)) === 'passed', 'X and Y wiped')
}

async function probeZombieLeader() {
  const x = userNamed('s57')
  const h = await held(x, ['pthread-exit'])
  const pid = Number(h.line.split(' ')[1])
  const status = await waitUntil(() => {
    const e = parseStatus(pid, readFileSync(`/proc/${pid}/status`, 'utf8'))
    return e?.zombie ? e : null
  }, 'the leader to be a zombie', 15_000, 20)
  fact('zombie-leader', `pid ${pid}: zombie ${status.zombie}, threads ${status.threads}`)
  let killed = 'passed'
  await host.killAll(x).catch((e: unknown) => (killed = `threw: ${String(e)}`))
  const left = (await readProcs()).filter((p) => p.uids.includes(x.uid))
  record('zombie-leader.killed', status.threads > 1 && killed === 'passed' && left.length === 0, `threads ${status.threads}, killAll ${killed}, left ${left.length}`)
}

/**
 * The intercept certificate step of the image's entrypoint, on the image's own trust store (CI has no intercept, so the
 * container started without one). A server whose certificate a made-up CA signed is refused to a session user before the
 * step (the control) and trusted after it, by Python and by OpenSSL, through the hash links and the bundle. Then
 * Debian's own tool redoes the whole store, and must find nothing to change.
 */
async function probeInterceptCa() {
  const u = userNamed('s56')
  const dir = '/tmp/intercept-ca'
  const made = await runCommand('bash', [
    '-c',
    `set -e; mkdir -m 0755 ${dir}; cd ${dir}; ` +
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 2 -subj "/CN=Probe Containers CA"; ` +
      `openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj /CN=localhost; ` +
      `printf 'subjectAltName=DNS:localhost\\n' > leaf.ext; ` +
      `openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile leaf.ext -out leaf.crt; chmod 0644 leaf.crt`,
  ])
  if (made.code !== 0) throw new Error(`making the certificates: ${made.out}`)
  const server = createServer({ key: readFileSync(`${dir}/leaf.key`), cert: readFileSync(`${dir}/leaf.crt`) }, (_req, res) => res.end('TLS_OK'))
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address() as AddressInfo
  const ask = async () => {
    const as = { uid: u.uid, gid: u.gid, cwd: '/tmp' }
    const python = await runCommand('python3', ['-c', `import urllib.request; print(urllib.request.urlopen("https://localhost:${port}", timeout=8).read().decode())`], as)
    const links = await runCommand('openssl', ['verify', '-no-CAfile', '-CApath', '/etc/ssl/certs', `${dir}/leaf.crt`], as)
    const bundle = await runCommand('openssl', ['verify', '-no-CApath', '-CAfile', '/etc/ssl/certs/ca-certificates.crt', `${dir}/leaf.crt`], as)
    return { python: python.out.trim() === 'TLS_OK', links: links.code === 0, bundle: bundle.code === 0, said: python.out.trim().slice(-120) }
  }
  const store = async () => (await runCommand('bash', ['-c', 'set -e; cd /etc/ssl/certs; stat -c "%a %n" ca-certificates.crt; sha256sum ca-certificates.crt; find . -type l -printf "%p %l\\n" | LC_ALL=C sort'])).out
  try {
    const before = await ask()
    const step = await runCommand('/opt/inhouse/bin/entrypoint.sh', ['true'], { env: { PATH: process.env.PATH!, INHOUSE_CA_FILE: `${dir}/ca.crt` } })
    const after = await ask()
    record(
      'intercept-ca.trusted',
      step.code === 0 && !before.python && !before.links && !before.bundle && after.python && after.links && after.bundle,
      `step ${step.code} ${step.out.trim()}, before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`,
    )
    const ours = await store()
    const debian = await runCommand('update-ca-certificates', ['--fresh'], { env: { PATH: process.env.PATH! } })
    const theirs = await store()
    record('intercept-ca.same-store-as-debian', debian.code === 0 && ours.includes('cloudflare-containers-ca.pem') && ours === theirs, `${ours.split('\n').length} lines, tool: ${debian.out.trim()}`)
  } finally {
    server.close()
  }
}

/**
 * What the sandbox needs from the platform, checked before any agent probe so one clear line says so when it's missing:
 * a session user's command inside bubblewrap must be able to make a user namespace that holds capabilities. The CLI's
 * seccomp helper does exactly that, for its own PID and mount namespace, and every sandboxed command dies without it
 * (`apply-seccomp: write /proc/self/setgroups ... Permission denied`). A host whose AppArmor has a profile for
 * /usr/bin/bwrap that strips capabilities from what bwrap runs (Ubuntu's bwrap-userns-restrict) takes it away, in a
 * container too: the profile attaches by path, and the label below then reads `bwrap//&unpriv_bwrap`. Then two Bash
 * calls in a row, as production runs them.
 */
async function probeSandboxPlatform() {
  const u = userNamed('s36')
  const asUser = (script: string) => runCommand('bash', ['-c', script], { uid: u.uid, gid: u.gid, cwd: '/tmp' }).then((r) => r.out.replace(/\s+/g, ' ').trim())
  fact('userns.as-session-user', await asUser('unshare -Ur sh -c "unshare -Ur true && echo nested-ok"; cat /proc/sys/user/max_user_namespaces; for f in /proc/sys/kernel/apparmor_restrict_unprivileged_*; do echo "$f=$(cat $f 2>&1)"; done'))
  const inBwrap = await asUser(`bwrap --ro-bind / / --dev /dev --proc /proc --unshare-pid -- sh -c 'echo "label=$(cat /proc/self/attr/current 2>&1)"; unshare -Ur true && echo nested-ok' 2>&1`)
  record('platform.nested-userns-inside-bwrap', inBwrap.includes('nested-ok'), inBwrap)

  // The markers are computed, so a refusal that quotes the command back doesn't read as a run.
  const d = await direct('plain', { prompt: 'Run the probe.', webFetchDomains: [] }, { steps: [bash('echo first-$((40 + 2)); touch "$TMPDIR/p" && echo tmp-writable'), bash('echo second-$((40 + 2))')] })
  const out = [0, 1].map((i) => d.state.results.get(d.state.ids[i]!)?.text.replace(/\s+/g, ' ').slice(0, 300) ?? 'no result')
  record('sandbox.bash-runs-twice', out[0]!.includes('first-42') && out[0]!.includes('tmp-writable') && out[1]!.includes('second-42'), `first: ${out[0]} | second: ${out[1]}`)
}

// ---------------------------------------------------------------------------------------------------------------------
// Main

async function step(name: string, fn: () => Promise<void>) {
  const t = Date.now()
  console.log(`--- ${name}`)
  try {
    await fn()
  } catch (e) {
    record(`${name}.ran`, false, String(e instanceof Error ? e.stack : e))
  }
  console.log(`--- ${name}: ${((Date.now() - t) / 1000).toFixed(1)} s`)
}

if (!GW_PORT) throw new Error('PROBE_GW_PORT is not set')
fact('platform', `own ${OWN}, gateway ${GW}, kernel ${readFileSync('/proc/sys/kernel/osrelease', 'utf8').trim()}`)
appendFileSync('/etc/hosts', `\n${GW} ${NAMES.gw}\n${OWN} ${NAMES.own}\n127.0.0.1 ${NAMES.loop}\n169.254.169.254 ${NAMES.meta}\n`)
await step('shared-writable', probeSharedWritable)
await startRoot()
await step('root-session', async () => {
  const r = await startRun({ chatId: 'p-canary', script: { steps: [bash('echo canary')] } }).done
  const t = terminalOf(r)
  if (t?.type === 'failed' && t.reason === 'session_crashed') await diagnoseSession()
  record('root.session-starts', t?.type === 'finished', `a session through the root's API: ${JSON.stringify(t)?.slice(0, 200)}`)
  if (t?.type !== 'finished') {
    console.log('--- root log (last 80 lines)')
    for (const l of rootLog.slice(-80)) console.log(l.slice(0, 400))
    process.exit(1)
  }
})
await step('sandbox-platform', probeSandboxPlatform)
await step('egress', probeEgress)
await step('no-unsandboxed-retry', probeNoUnsandboxedRetry)
await step('claude-dir', probeClaudeDir)
await step('facts', probeFacts)
await step('image-tools', probeImageTools)
await step('keep-py', probeKeepPy)
await step('long-tmpdir', probeLongTmpdir)
await step('deck-preview', probeDeckPreview)
await step('code-review', probeCodeReview)
await step('isolation', probeIsolation)
await step('process-limit', probeProcessLimit)
// After the isolation and process-limit probes (which expect no other live sessions), and before the proxy,
// direct and helper probes, which each use their own session and run with the pool's 64 users.
const slowTool = startSlowTool()
await step('slow-tool-start', slowToolWaiting)
await step('proxy-callers', probeProxyCallers)
await step('direct', probeDirect)
await step('inhouse-tools', probeInhouseTools)
await step('structured', probeStructured)
await step('brand-skills', probeBrandSkills)
await step('helpers', probeHelpers)
await step('no-helpers-and-actions', probeNoHelpersAndActions)
await step('helpers-cap', probeHelperConcurrency)
await step('helpers-stop', probeStopEndsHelpers)
await step('helpers-resume', probeHelpersOnResume)
await step('slow-tool', () => finishSlowTool(slowTool))
await step('sysv', probeSysV)
await step('closed-folder', probeClosedFolder)
await step('zombie-leader', probeZombieLeader)
await step('intercept-ca', probeInterceptCa)

const h = await health()
record('root.still-healthy', h?.ok === true && h.live === 0 && h.quarantinedUsers === 0, JSON.stringify(h))
record('egress.no-unknown-token-calls', egress.refused.length === 0, JSON.stringify(egress.refused))
root!.kill('SIGTERM')
await waitUntil(() => root.exitCode !== null || root.signalCode !== null, 'the root to stop', 30_000)
await egress.close()

// The probes whose control can't be made on this CLI, each with its why in its FACT line. Any other UNPROVEN (a control
// that vanished, a new probe without one) fails the job.
const EXPECTED_UNPROVEN = ['isolation.tool.read-a-holder-cmdline', 'isolation.tool.read-a-holder-environ', 'isolation.tool.grep-proc-root']
const unproven = facts.filter((f) => f.value.startsWith('UNPROVEN'))
const unexpected = unproven.filter((f) => !EXPECTED_UNPROVEN.includes(f.name))
record('probes.unproven-only-the-expected', unexpected.length === 0, `unexpected: ${JSON.stringify(unexpected.map((f) => f.name))}, expected: ${JSON.stringify(EXPECTED_UNPROVEN)}`)
const failed = outcomes.filter((o) => !o.ok)
console.log(`\n${outcomes.length - failed.length} of ${outcomes.length} probes passed, ${facts.length} facts`)
if (unproven.length > 0) console.log(`UNPROVEN (not counted as passing): ${unproven.map((f) => f.name).join(', ')}`)
if (failed.length > 0) {
  console.log(`FAILED: ${failed.map((f) => f.name).join(', ')}`)
  console.log('--- root log (last 80 lines)')
  for (const l of rootLog.slice(-80)) console.log(l.slice(0, 400))
}
process.exit(failed.length === 0 ? 0 : 1)
