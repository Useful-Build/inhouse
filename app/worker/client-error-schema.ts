// The body of POST /api/client-error. The error fields (message, stack, url, release, kind, demo) are read leniently by
// `scrubReport`, as before, so an older tab's report still lands; the `trace` context is new and strict: a field it doesn't
// name, a string outside its pattern, or more crumbs than the ring holds refuses the whole report.
import { z } from 'zod'
import { CRUMBS_MAX, CRUMB_KINDS, SLUG, TEMPLATE } from './scrub.ts'

const Slug = z.string().regex(SLUG)
const Template = z.string().regex(TEMPLATE)

export const CrumbSchema = z.strictObject({
  k: z.enum(CRUMB_KINDS),
  // Epoch ms, up to the year 2100.
  t: z.number().int().min(0).max(4_102_444_800_000),
  id: Slug.optional(),
  n: z.number().int().min(0).max(65_535).optional(),
  p: Template.optional(),
})

export const TraceSchema = z.strictObject({
  req: Slug.optional(),
  route: Template.optional(),
  label: Slug.optional(),
  code: Slug.optional(),
  crumbs: z.array(CrumbSchema).max(CRUMBS_MAX),
})

export const ClientErrorBodySchema = z.strictObject({
  message: z.unknown().optional(),
  stack: z.unknown().optional(),
  url: z.unknown().optional(),
  release: z.unknown().optional(),
  kind: z.unknown().optional(),
  demo: z.unknown().optional(),
  trace: TraceSchema.optional(),
})
