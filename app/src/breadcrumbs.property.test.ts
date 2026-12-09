// What the client builds into a report always passes the Worker's strict schema, so a report is never refused for its own
// context: arbitrary hashes (an empty one, a cleared address bar), paths, ids, codes and labels, in every crumb kind.
import { fc, test } from '@fast-check/vitest'
import { afterEach, expect, vi } from 'vitest'
import { runs } from '../shared/testing/prop-runs'
import { TraceSchema } from '../worker/client-error-schema'
import { CRUMB_KINDS } from '../worker/scrub'
import { crumb, noteRequestId, noteRoute, resetBreadcrumbs, template, traceOf } from './breadcrumbs'

afterEach(() => vi.unstubAllGlobals())

test.prop([fc.string(), fc.string(), fc.string(), fc.string(), fc.string(), fc.constantFrom(...CRUMB_KINDS), fc.integer({ min: 0, max: 5000 })], { numRuns: runs('default') })(
  'any hash, path, id, code, label and kind builds a trace the schema takes',
  (hash, path, id, code, label, kind, n) => {
    resetBreadcrumbs()
    vi.stubGlobal('location', { hash })
    noteRoute(hash)
    crumb(kind, { id, n, p: template(path) })
    crumb('fetch.fail', { id: hash, p: template(hash) })
    noteRequestId(id)
    expect(TraceSchema.safeParse(traceOf({ label, code })).success).toBe(true)
  },
)
