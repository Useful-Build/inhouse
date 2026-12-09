// A recording tracer for tests: `installTracing` gets an `enterSpan` that keeps every span (its name, attributes,
// exceptions, statuses, and whether it has ended), so a test can say which spans a code path opened and what they hold.
// A span ends as the runtime's does: when its callback returns, or when the thenable it returned settles.
// No vitest import: the hub's tests use it too, and the hub's CI job has no app/node_modules to resolve vitest from.
// Each test file removes the tracer itself with `afterEach(stopRecordingSpans)`.
import { installTracing } from '../trace/span.ts'

export interface RecordedSpan {
  name: string
  attrs: Record<string, unknown>
  exceptions: unknown[]
  statuses: { code: string; message?: string }[]
  ended: boolean
}

export interface Recorder {
  spans: RecordedSpan[]
  /** The spans with this name, in the order they started. */
  named(name: string): RecordedSpan[]
  /** The one span with this name (throws when there are none or several). */
  one(name: string): RecordedSpan
}

/** Starts recording spans until `stopRecordingSpans` runs (each test file calls it after each test). */
export function recordSpans(): Recorder {
  const spans: RecordedSpan[] = []
  const enterSpan = (name: string, cb: (span: Span) => unknown): unknown => {
    const rec: RecordedSpan = { name, attrs: {}, exceptions: [], statuses: [], ended: false }
    spans.push(rec)
    const span = {
      isTraced: true,
      setAttribute(k: string, v: unknown) { rec.attrs[k] = v; return span },
      recordException(e: unknown) { rec.exceptions.push(e) },
      setStatus(s: { code: string; message?: string }) { rec.statuses.push(s); return span },
    }
    const out = cb(span as unknown as Span)
    if (typeof (out as { then?: unknown } | null)?.then === 'function') {
      ;(out as PromiseLike<unknown>).then(() => { rec.ended = true }, () => { rec.ended = true })
    } else {
      rec.ended = true
    }
    return out
  }
  installTracing({ enterSpan } as unknown as Pick<Tracing, 'enterSpan'>)
  const named = (name: string) => spans.filter(s => s.name === name)
  return {
    spans,
    named,
    one(name) {
      const found = named(name)
      if (found.length !== 1) throw new Error(`expected one ${name} span, found ${found.length}: ${spans.map(s => s.name).join(', ')}`)
      return found[0]!
    },
  }
}

/** Removes the recording tracer, so no span leaks into the next test. */
export const stopRecordingSpans = (): void => installTracing(null)
