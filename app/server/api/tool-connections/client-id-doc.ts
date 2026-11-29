// The public Client ID Metadata Document's shape (Stage 1 M4-O1b, N40), the one place it is written. No imports on
// purpose: the hub's fixture tests import this file to prove the fixture login server accepts exactly what the product
// serves, and the hub's test project can't resolve the product's npm packages. The route is client-id.ts.

/** The document's path on the brand's host. */
export const CLIENT_ID_PATH = '/oauth/client.json'
/** The return address's path on each app (route 69). */
export const CONNECT_RETURN_PATH = '/api/connect/callback'

/**
 * The document for these two app origins (bare `https://host`). `client_id` is its own address (the draft requires them
 * equal); the return addresses are the Inhouse team's and the brand's. A public client: no secret, no auth method.
 */
export function clientIdDocument(brandOrigin: string, inhouseOrigin: string): Record<string, unknown> {
  return {
    client_id: `${brandOrigin}${CLIENT_ID_PATH}`,
    client_name: 'Inhouse',
    redirect_uris: [`${inhouseOrigin}${CONNECT_RETURN_PATH}`, `${brandOrigin}${CONNECT_RETURN_PATH}`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}
