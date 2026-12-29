// The root runner: runs as root in the container. It serves the Worker on 8080, owns every run token in memory,
// runs the loopback proxy, and starts one process per session as that session's own OS user. It never loads the SDK.
// Without the real guards it refuses to start.
import { fileURLToPath } from 'node:url'
import { createProxy } from './proxy/server.ts'
import { apiPeerAllowed, readPeerUid } from './proxy/proc-net.ts'
import { createRoot } from './server/app.ts'
import type { PushFetch } from './server/pusher.ts'
import { readMemory } from './server/memory.ts'
import { productionDiskLow, productionSessionUsers } from './server/production.ts'
import { spawnSessionProcess } from './server/session-host.ts'
import { logCrashes } from './server/crash-log.ts'
import { bootMarks } from './server/boot-marks.ts'
import { runnerSwitch } from './switches.ts'

// When the root's code ran (its imports loaded), and when its API listened: `GET /boot`'s last two steps.
const codeRanAt = Date.now()
let listenedAt: number | null = null

const log = (entry: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...entry }))

function required(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

const port = Number(process.env.PORT ?? 8080)
const proxyPort = Number(process.env.PROXY_PORT ?? 8081)
// The Worker's egress: one upstream base URL, given at start. Not a secret (the egress checks every run token).
const upstream = new URL(required('EGRESS_URL'))

const users = productionSessionUsers()
// The bundle puts the session entry next to this one (dist/main.mjs, dist/session/main.mjs).
const sessionEntry = fileURLToPath(new URL('./session/main.mjs', import.meta.url))

const root = createRoot({
  users,
  spawnSession: spawnSessionProcess(sessionEntry),
  proxyPort,
  egressUrl: upstream.href,
  // Set by the image's entrypoint when Cloudflare's intercept CA is there (image/bin/entrypoint.sh).
  extraCaCerts: process.env.NODE_EXTRA_CA_CERTS || undefined,
  fetch: globalThis.fetch as PushFetch,
  stopGraceMs: 10_000,
  auditBackground: runnerSwitch(process.env, 'AUDIT_BACKGROUND'),
  runTimeoutMs: 30 * 60_000,
  memory: readMemory,
  diskLow: productionDiskLow,
  apiPeerAllowed,
  boot: () => bootMarks(process.env, codeRanAt, listenedAt),
  streamLive: runnerSwitch(process.env, 'STREAM_LIVE'),
  sessionKeep: runnerSwitch(process.env, 'SESSION_KEEP'),
  sessionPrestart: runnerSwitch(process.env, 'SESSION_PRESTART'),
  storeDelta: runnerSwitch(process.env, 'STORE_DELTA_CHECK'),
  log,
})

const proxy = createProxy({ upstream, lookupUid: (s) => readPeerUid(s, log), tokenForUid: root.tokenForUid, log })

proxy.listen(proxyPort, '127.0.0.1', () => log({ type: 'proxy_listening', port: proxyPort }))
root.server.listen(port, () => {
  listenedAt = Date.now()
  log({ type: 'runner_listening', port })
})
// Installed once started: a start-up refusal above (a missing pool user, an unset variable) is our own text and keeps
// Node's default report; from here on a crash logs the error's name and code only.
logCrashes(process, log)

// SIGTERM: no new runs (503), idle connections closed, and every run, starting ones included, gets interrupt(), flush,
// end (the session's stop path); then the root exits.
process.once('SIGTERM', () => {
  log({ type: 'sigterm', live: root.liveCount() })
  const stopped = root.stopAll()
  root.server.close()
  root.server.closeIdleConnections()
  void stopped.then(() => {
    proxy.close()
    process.exit(0)
  })
})
