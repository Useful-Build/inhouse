// The nightly catalog metadata check: reads each catalog server's public sign-in metadata (shared/catalog.ts) and fails
// when any of it moved from what the catalog's review recorded, so a moved login server, a dropped registration or a lost
// S256 is a review before a brand hits it at Connect. Read-only GETs of public metadata: no credential, no redirect
// followed, a time limit and a size cap on every answer. The order of addresses is the hub's (hub/connections/detect.ts).
//
//   node scripts/catalog-metadata.mjs        exit 0 when every entry still matches, 1 with each difference named
import { CATALOG } from '../shared/catalog.ts'

const TIMEOUT_MS = 15_000
const MAX_BYTES = 256 * 1024

/** One GET of a JSON document: `{ status, body }`, body null unless a 200 answered a JSON object within the cap. */
export async function getJson(address) {
  let status = 0
  let text
  try {
    const res = await fetch(address, { redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    status = res.status
    if (status !== 200) return { status, body: null }
    // Inside the try: the time limit covers the body too, so a server that stalls after its headers rejects here.
    text = await res.text()
  } catch (e) {
    return { status, body: null, error: e instanceof Error ? e.message : String(e) }
  }
  if (text.length > MAX_BYTES) return { status, body: null, error: 'over the size cap' }
  try {
    const body = JSON.parse(text)
    return { status, body: body !== null && typeof body === 'object' && !Array.isArray(body) ? body : null }
  } catch {
    return { status, body: null, error: 'not JSON' }
  }
}

const hrefOrNull = (s) => {
  if (typeof s !== 'string') return null
  try {
    return new URL(s).href
  } catch {
    return null
  }
}

/** RFC 9728 well-known addresses for an endpoint: the path-inserted one, then the origin's. */
export function resourceAddresses(endpoint) {
  const u = new URL(endpoint)
  const path = u.pathname === '/' ? '' : u.pathname
  return path === '' ? [`${u.origin}/.well-known/oauth-protected-resource`] : [`${u.origin}/.well-known/oauth-protected-resource${path}`, `${u.origin}/.well-known/oauth-protected-resource`]
}

/** RFC 8414 then OpenID discovery for an issuer, with the issuer's path inserted after the well-known part. */
export function issuerAddresses(issuer) {
  const u = new URL(issuer)
  const path = u.pathname.replace(/\/+$/, '')
  if (path === '') return [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`]
  return [`${u.origin}/.well-known/oauth-authorization-server${path}`, `${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`]
}

async function firstDocument(addresses, get) {
  for (const address of addresses) {
    const r = await get(address)
    if (r.body !== null) return { address, body: r.body }
  }
  return null
}

/** The differences between one entry and its live metadata, as plain lines; empty when it still matches. */
export async function checkEntry(entry, get = getJson) {
  const problems = []
  const prm = await firstDocument(resourceAddresses(entry.endpoint), get)
  if (prm === null) return [`no resource metadata at ${resourceAddresses(entry.endpoint).join(' or ')}`]
  const expected = entry.resource ?? entry.endpoint
  if (hrefOrNull(prm.body.resource) !== hrefOrNull(expected)) problems.push(`resource is ${JSON.stringify(prm.body.resource)}, the catalog says ${expected}`)
  const servers = prm.body.authorization_servers
  const issuer = Array.isArray(servers) ? servers[0] : undefined
  if (issuer !== entry.signIn.issuer) {
    problems.push(`login server is ${JSON.stringify(issuer)}, the catalog says ${entry.signIn.issuer}`)
    return problems
  }
  const as = await firstDocument(issuerAddresses(issuer), get)
  if (as === null) return [...problems, `no login server metadata at ${issuerAddresses(issuer).join(' or ')}`]
  const d = as.body
  const same = (label, live, want) => {
    if ((live ?? null) !== want) problems.push(`${label} is ${JSON.stringify(live ?? null)}, the catalog says ${JSON.stringify(want)}`)
  }
  same('issuer', d.issuer, entry.signIn.issuer)
  same('authorize', d.authorization_endpoint, entry.signIn.authorize)
  same('token', d.token_endpoint, entry.signIn.token)
  same('registration', d.registration_endpoint, entry.signIn.registration)
  const pkce = d.code_challenge_methods_supported
  if (!Array.isArray(pkce) || !pkce.includes('S256')) problems.push(`S256 PKCE is not listed (${JSON.stringify(pkce ?? null)}), so Connect refuses it`)
  const cimd = d.client_id_metadata_document_supported === true
  const registers = typeof d.registration_endpoint === 'string'
  const client = cimd && registers ? 'cimd+dcr' : cimd ? 'cimd' : registers ? 'dcr' : 'none'
  if (client !== entry.client) problems.push(`client is ${client}, the catalog says ${entry.client}`)
  return problems
}

/** Every entry's differences, in catalog order. */
export async function checkCatalog(entries = CATALOG, get = getJson) {
  const out = []
  for (const e of entries) out.push({ key: e.key, problems: await checkEntry(e, get) })
  return out
}

if (import.meta.main) {
  const results = await checkCatalog()
  let failed = 0
  for (const { key, problems } of results) {
    if (problems.length === 0) {
      console.log(`ok   ${key}`)
      continue
    }
    failed++
    console.log(`FAIL ${key}`)
    for (const p of problems) console.log(`     ${p}`)
  }
  console.log(failed === 0 ? `All ${results.length} catalog entries match their live metadata.` : `${failed} of ${results.length} catalog entries moved: review the entry and its manifest before Connect meets it.`)
  process.exit(failed === 0 ? 0 : 1)
}
