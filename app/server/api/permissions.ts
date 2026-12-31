// Routes 110 and 111: the "Always allow" permissions a person can see and remove. Members and
// Admins only (the matrix); the rule on the object is the store's, in its statement: a member sees and removes their own
// grants, an admin sees and removes any. No route here creates a grant: a person's "Always allow" is the outbox's answer, and
// an Admin's for the whole workspace is a level on the connector's page (route 151), which this list leaves out.
import { PermissionIdSchema, PermissionsListSchema, PermissionSchema, RemovePermissionInputSchema } from '../../shared/contract/permissions.ts'
import { personViewer, readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'
import { z } from 'zod'

/** Route 110, `GET /api/permissions`: `{ items }`, newest first. */
export async function listPermissions(c: ApiCtx): Promise<Response> {
  const query = readQuery(c.request, z.object({}).strict())
  if ('error' in query) return query.error
  return apiJson(PermissionsListSchema.parse({ items: await storesOf(c).permissions.list(personViewer(c)) }))
}

/**
 * Route 111, `POST /api/permissions/:id/remove` `{ ifRev }`: the viewer's list after the removal. 409 with `current`
 * when stale; 404 for an id the viewer can't see, or one already removed.
 */
export async function removePermission(c: ApiCtx): Promise<Response> {
  const id = PermissionIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, RemovePermissionInputSchema)
  if ('error' in body) return body.error
  const done = await storesOf(c).permissions.remove({ id: id.data, ifRev: body.ok.ifRev }, personViewer(c), writer(c))
  if ('ok' in done) return apiJson(PermissionsListSchema.parse({ items: done.ok }))
  if ('conflict' in done) return apiError('conflict', { current: PermissionSchema.parse(done.conflict) })
  return apiError('not_found')
}
