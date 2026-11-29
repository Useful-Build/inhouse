// Route 170, `GET /oauth/client.json` (Stage 1 M4-O1b, N40): Inhouse's public Client ID Metadata Document, the page a
// login server fetches to learn who "Inhouse" is when it supports `client_id_metadata_document_supported` (the OAuth
// Client ID Metadata Document draft, https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/;
// MCP authorization 2025-11-25 names it as the preferred client source, read 2026-11-28).
// - It is served outside sign-in, like the webhook rows (server/public/serve.ts runs before api.ts): a login server has
//   no Access JWT. That is safe because the document is static and public by design.
// - Everything in it comes from the Worker's own access config (`INHOUSE_ACCESS`), never from the request: not the
//   `Host`, not a header, not the query. So it is the same whatever the caller says, and an unreadable config is a 503,
//   not a document built from a guess. The query is never read, logged or echoed.
// - `client_id` is the document's own address on the brand's host (the draft requires them equal); the two return
//   addresses are the Inhouse team's and the brand's (`/api/connect/callback` on each), which the hub's two configured
//   addresses (`CONNECT_REDIRECT_URI`, `CONNECT_REDIRECT_URI_BRAND`) must match exactly. A public client: no secret.
// - No cookie and no redirect, on any path through here.
import { loadAccessConfig } from '../../auth/config.ts'
import { apiError, apiJson } from '../../http.ts'
import { clientIdDocument } from './client-id-doc.ts'

/** What a route outside sign-in gets: the request (its query is never read) and the env, no principal. */
export interface PublicContext {
  request: Request
  env: Pick<Env, 'INHOUSE_ACCESS'>
  requestId: string
}

/** Route 170. A missing or invalid access config is 503 `unavailable` (`loadAccessConfig` logs the failing paths once). */
export async function getClientId(c: PublicContext): Promise<Response> {
  const config = loadAccessConfig(c.env.INHOUSE_ACCESS)
  const brand = config?.apps.find(a => a.name === 'brand')
  const inhouse = config?.apps.find(a => a.name === 'inhouse')
  if (!brand || !inhouse) return apiError('unavailable')
  return apiJson(clientIdDocument(brand.origin, inhouse.origin))
}
