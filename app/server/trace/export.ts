// Where the Worker's Langfuse export starts: the key, the exact secret values the scrubber must catch, and one bounded
// send that never slows or breaks its caller. Spans are built elsewhere (turn-spans.ts in the BrandAgent at a turn's
// settle, generation.ts in the egress at a model call's close); both hand them to the sink this module makes.
//
// The sink exists only while the product Worker holds `TRACE_EXPORT_KEY` (Langfuse's `base64(public:secret)` for this
// brand's project): no key, no sink, so nothing is built or sent. It runs the send under the caller's `waitUntil`, after
// the caller's answer, with one 5 s deadline for the whole export; a failure is one `trace_export_failed` line with a
// status and never a body, a key or content. Decision 0034 says what a span may carry.
import { sendSpans } from './langfuse.ts'
import type { TraceSpan } from './langfuse.ts'
import { safeError } from '../safe-error.ts'

/** The whole export's budget, every request and every body read together. */
export const EXPORT_DEADLINE_MS = 5_000

export interface ExportConfig {
  /** The whole `Authorization` value. */
  authHeader: string
  /** Every secret value the Worker holds, for the scrubber's exact match. */
  known: readonly string[]
}

/**
 * The product Worker's secrets (wrangler.product.jsonc `secrets.required`, plus the export key itself). A new Worker
 * secret belongs here too, so its value can never leave in a span even if some content quotes it.
 */
export const WORKER_SECRET_NAMES = ['AUDIT_HASH_KEY', 'AI_GATEWAY_TOKEN', 'SHOPIFY_WEBHOOK_SECRETS', 'TRACE_EXPORT_KEY', 'SLACK_SIGNING_SECRET'] as const

type SecretEnv = Partial<Record<(typeof WORKER_SECRET_NAMES)[number], unknown>>

/** The exact values to scrub: each secret, its trimmed form, and the parts a composite secret is made of. */
export function knownSecrets(env: SecretEnv): string[] {
  const out = new Set<string>()
  const add = (v: unknown) => {
    if (typeof v !== 'string' || v.trim() === '') return
    out.add(v)
    out.add(v.trim())
  }
  for (const name of WORKER_SECRET_NAMES) add(env[name])
  // A JSON array of Shopify app secrets: each one can show up alone.
  if (typeof env.SHOPIFY_WEBHOOK_SECRETS === 'string') {
    try {
      const list: unknown = JSON.parse(env.SHOPIFY_WEBHOOK_SECRETS)
      if (Array.isArray(list)) for (const s of list) add(s)
    } catch {
      // Not JSON: the whole value is already in the list.
    }
  }
  // `base64(public:secret)`: the decoded pair and its secret half can show up alone.
  if (typeof env.TRACE_EXPORT_KEY === 'string' && env.TRACE_EXPORT_KEY.trim() !== '') {
    try {
      const decoded = atob(env.TRACE_EXPORT_KEY.trim())
      add(decoded)
      const at = decoded.indexOf(':')
      if (at >= 0) add(decoded.slice(at + 1))
    } catch {
      // Not base64: Langfuse refuses the key and the export logs its 401.
    }
  }
  return [...out]
}

/** The export's settings, or null when the Worker holds no key (export off). */
export function exportConfig(env: SecretEnv): ExportConfig | null {
  const key = typeof env.TRACE_EXPORT_KEY === 'string' ? env.TRACE_EXPORT_KEY.trim() : ''
  if (key === '') return null
  return { authHeader: `Basic ${key}`, known: knownSecrets(env) }
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

const NULL_BODY = new Set([101, 204, 205, 304])

const deadlineError = () => new DOMException('trace export deadline', 'TimeoutError')

/**
 * Sends `spans` under one deadline and never throws. The deadline is a plain timer (so tests drive it with fake timers)
 * that aborts the request and also bounds a fetch or a body read that ignores the abort: `sendSpans` then sees a
 * `TimeoutError` and logs its one `trace_export_failed` line with `status: 'timeout'`.
 */
export async function exportSpans(spans: readonly TraceSpan[], config: ExportConfig, fetchImpl: Fetch): Promise<'sent' | 'failed' | 'empty'> {
  if (spans.length === 0) return 'empty'
  const deadline = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = deadlineError()
      deadline.abort(err)
      reject(err)
    }, EXPORT_DEADLINE_MS)
  })
  // Raced below; this keeps a deadline that fires after the send ended from being an unhandled rejection.
  expired.catch(() => undefined)
  const bounded: typeof fetch = async (input, init) => {
    if (deadline.signal.aborted) throw deadlineError()
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal
    const res = await Promise.race([fetchImpl(input, { ...init, signal }), expired])
    // The body is read here, under the same deadline, so the sender's own read can't hang.
    const text = await Promise.race([res.text(), expired])
    // A null-body status (204, 205, 304) refuses any body, even an empty one, and would read as a network failure.
    return new Response(NULL_BODY.has(res.status) ? null : text, { status: res.status, headers: res.headers })
  }
  try {
    return await sendSpans(spans, config, bounded)
  } catch {
    // sendSpans never throws; this keeps that promise even if it someday does.
    console.warn({ event: 'trace_export_failed', status: 'threw' })
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Takes a turn's or a call's spans, or a promise of them (a build that still reads storage; null: nothing to send), and
 * sends them after the caller's answer. Never throws; a build that rejects is one `trace_export_failed` line.
 */
export type SpanSink = (spans: readonly TraceSpan[] | Promise<readonly TraceSpan[] | null>) => void

/** The sink for this Worker, or undefined when it holds no key. `waitUntil` keeps the send alive past the answer. */
export function spanSink(env: SecretEnv, waitUntil: (p: Promise<unknown>) => void, fetchImpl: Fetch = (input, init) => fetch(input, init)): SpanSink | undefined {
  const config = exportConfig(env)
  if (config === null) return undefined
  const run = async (spans: Parameters<SpanSink>[0]): Promise<'sent' | 'failed' | 'empty'> => {
    let built: readonly TraceSpan[] | null
    try {
      built = await spans
    } catch (err) {
      console.warn({ event: 'trace_export_failed', status: 'build', error: safeError(err) })
      return 'failed'
    }
    return built === null ? 'empty' : exportSpans(built, config, fetchImpl)
  }
  return spans => {
    try {
      waitUntil(run(spans))
    } catch {
      console.warn({ event: 'trace_export_failed', status: 'threw' })
    }
  }
}
