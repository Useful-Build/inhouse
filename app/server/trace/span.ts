// The in-account span helper: a named span over the Workers runtime's `tracing.enterSpan`, which ends it when `fn`
// returns, throws or its promise settles, and parents it from the async context (no manual wiring). Spans stay in the
// brand's own Cloudflare account (Workers Traces, wrangler `observability.traces`). Docs read 2026-12-08:
// https://developers.cloudflare.com/workers/observability/traces/custom-spans/
//
// What goes in a span: ids, codes, counts and timings, under `inhouse.` keys (or an OTel name where one exists). Never
// a credential, a token, an OAuth code or state, a header value or a body, and no business content either: an error is
// recorded by `safeError` (its name and known code), never its message or stack, which can quote any of those.
//
// This module doesn't import `cloudflare:workers`: the seed, eval and build scripts load server code under plain Node,
// which can't resolve it. Each Worker's main module hands it the runtime's `tracing` once (`installTracing`), before any
// handler runs; the Durable Objects and entrypoints it exports share that module. Until then (Node, or a test that
// imports a module on its own) `withSpan` runs `fn` with a span that records nothing.
import { safeError } from '../safe-error.ts'

export type SpanAttrs = Record<string, string | number | boolean | undefined>

let tracer: Pick<Tracing, 'enterSpan'> | null = null

/** Called by a Worker's main module with `tracing` from `cloudflare:workers` (null: back to no spans, tests only). */
export function installTracing(t: Pick<Tracing, 'enterSpan'> | null): void {
  tracer = t
}

/**
 * Runs `fn` inside a span named `name` (dotted lower case: `api.request`, `egress.model`) with `attrs` set first
 * (undefined values dropped). A throw or a rejection marks the span as failed and passes through unchanged.
 */
export function withSpan<T>(name: string, attrs: SpanAttrs, fn: (span: Span) => T): T {
  if (tracer === null) return fn(NO_SPAN)
  return tracer.enterSpan(name, span => {
    setAttrs(span, attrs)
    let out: T
    try {
      out = fn(span)
    } catch (err) {
      markError(span, err)
      throw err
    }
    // Any thenable, not only a `Promise`: a Durable Object stub's RPC answer is a thenable of its own, and its rejection
    // must mark the span too. `.then(undefined, ...)` keeps it a thenable without `Promise.resolve`'s copy.
    if (isThenable(out)) {
      return out.then(undefined, (err: unknown) => {
        markError(span, err)
        throw err
      }) as T
    }
    return out
  })
}

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function'

/**
 * A step that answered with a failure as a value (a refusal, a 5xx, `needs_check`) rather than a throw: `inhouse.outcome`
 * is our closed code, and a failure also sets the span's error status, so a filter on errors finds it. The code is ours
 * (never vendor text).
 */
export function markOutcome(span: Span, outcome: string, failed: boolean): void {
  span.setAttribute('inhouse.outcome', outcome)
  if (failed) span.setStatus({ code: 'error', message: outcome })
}

/** `attrs` on `span`, undefined values left out (the runtime ignores them too; this keeps the rule ours). */
export function setAttrs(span: Span, attrs: SpanAttrs): void {
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) span.setAttribute(k, v)
}

/** The span failed: its status is `error` and the exception is the error's safe name only. */
export function markError(span: Span, err: unknown): void {
  const name = safeError(err)
  span.recordException({ name })
  span.setStatus({ code: 'error', message: name })
}

/** The span `fn` gets before a Worker handed over `tracing`: every call does nothing, as on an untraced request. */
const NO_SPAN: Span = {
  isTraced: false,
  spanContext: () => ({ traceId: '', spanId: '', traceFlags: 0 }),
  setAttribute() { return NO_SPAN },
  setAttributes() { return NO_SPAN },
  recordException() {},
  updateName() { return NO_SPAN },
  setStatus() { return NO_SPAN },
  end() {},
} as unknown as Span
