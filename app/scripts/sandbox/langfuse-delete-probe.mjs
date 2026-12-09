// The three delete calls the retention task rests on, against the sandbox Langfuse project, before a brand gets a key.
// The Langfuse docs say nothing on any of them, and one 4xx id would stall the daily delete on the same ids forever:
//   (a) a trace id older than the plan's read window (one the sandbox exported earlier),
//   (b) a trace id that was never stored,
//   (c) (a)'s id again, twice in one body: a re-sent day after a failure, and a repeated id in one call.
// Each should answer 2xx. Run by hand (see docs/runbook-tracing.md), with the key from the environment only:
//   LANGFUSE_KEY=<base64 public:secret> node scripts/sandbox/langfuse-delete-probe.mjs <old trace id>
//   LANGFUSE_KEY=<base64 public:secret> node scripts/sandbox/langfuse-delete-probe.mjs --turn <old sandbox turn id>
// (the second form derives the trace id the exporter gave that turn).
// It prints one status code per call and nothing else: never the key, an id or a response body.
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { LANGFUSE_HOST } from '../../server/egress/langfuse.ts'
import { traceIdOf } from '../../server/trace/langfuse.ts'

const TRACE_ID = /^[0-9a-f]{32}$/

/** The three calls in order, each as { label, traceIds }. `neverId` is a fresh random id no project holds. */
export function probeCalls(oldId, neverId) {
  if (!TRACE_ID.test(oldId) || !TRACE_ID.test(neverId)) throw new Error('a trace id is 32 lower-case hex characters')
  return [
    { label: '(a) an old stored id', traceIds: [oldId] },
    { label: '(b) a never-stored id', traceIds: [neverId] },
    { label: '(c) the old id again, twice', traceIds: [oldId, oldId] },
  ]
}

/** The old trace id from the command line: a trace id as given, or `--turn <turnId>` mapped the exporter's way. */
export async function oldIdOf(args) {
  if (args.length === 1 && TRACE_ID.test(args[0])) return args[0]
  if (args.length === 2 && args[0] === '--turn' && args[1].trim() !== '') return traceIdOf(args[1])
  return null
}

/** Sends the calls one after another; returns each label with its HTTP status, or the error's class when none came. */
export async function probe({ key, oldId, neverId = randomBytes(16).toString('hex'), fetchImpl = fetch }) {
  if (!key?.trim()) throw new Error('LANGFUSE_KEY is not set')
  const out = []
  for (const { label, traceIds } of probeCalls(oldId, neverId)) {
    try {
      const res = await fetchImpl(`${LANGFUSE_HOST}/api/public/traces`, {
        method: 'DELETE',
        headers: { authorization: `Basic ${key.trim()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ traceIds }),
        signal: AbortSignal.timeout(10_000),
      })
      await res.body?.cancel()
      out.push({ label, status: res.status })
    } catch (e) {
      out.push({ label, status: e instanceof Error ? e.name : 'error' })
    }
  }
  return out
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const oldId = await oldIdOf(process.argv.slice(2))
  if (oldId === null) {
    console.error('usage: LANGFUSE_KEY=<base64 public:secret> node scripts/sandbox/langfuse-delete-probe.mjs <old trace id, 32 hex> | --turn <turn id>')
    process.exit(2)
  }
  try {
    for (const { label, status } of await probe({ key: process.env.LANGFUSE_KEY, oldId })) console.log(`${label}: ${status}`)
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'failed')
    process.exit(1)
  }
}
