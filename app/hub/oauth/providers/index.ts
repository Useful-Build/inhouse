// Named provider profiles (Stage 1 M4-O3, N41): the only place a security exception to the sign-in standard lives.
//
// - E8, an issuer published as a template (`TemplateIssuerProfile`): the discovery origin is pinned, the connection's
//   confirmed issuer names one concrete tenant, and the expected issuer is the published template with that tenant,
//   compared exactly. Another tenant, a shared name in the tenant's place, or a template from any other origin or path
//   is refused. On the template branch `iss` is required even when the shared document doesn't advertise it: the
//   shared authorize and token addresses answer for every tenant, so `iss` is the only tenant check (#811). The SDK's `skipIssuerMetadataValidation` is set only on the one discovery call a matched profile makes,
//   never as a global, and our own checks replace the echo it skips.
// - E9, a server that refuses `resource` (`NoResourceProfile`): `resource` is left out of the authorize, code and
//   renewal requests only for an issuer a named profile lists. The resource metadata must still name our endpoint and
//   the token still goes only there (the guarded sender's rule). A generic server's `invalid_target` is never retried
//   without it.
// - E11 has no profile: a present `iss` is always compared exactly (plan section 0; oauth/flow.ts `issRefusal`).
//
// A profile is matched only from the connection's confirmed issuer (an Inhouse team confirm at prepare), never from a
// login server's answer. Tests pass profiles pinned to the fixture login server through `SignInCoreDeps.providerProfiles`;
// a deployment never does (absent: `PROVIDER_PROFILES`).
import { MICROSOFT_ENTRA_TEMPLATE_ISSUER, MICROSOFT_V2_NO_RESOURCE } from './microsoft'

/** E8: a server that publishes its issuer as a template with one `{tenantid}`. */
export type TemplateIssuerProfile = {
  readonly id: string
  readonly exception: 'E8'
  /** The pinned origin: discovery, the template and every issuer it gives live on it. */
  readonly origin: string
  /** Each published template, as a path on `origin` holding `{tenantid}` once. */
  readonly templates: readonly string[]
  /** The shared names a resource's metadata may name in the tenant's place (its discovery addresses). */
  readonly shared: readonly string[]
  /** What a concrete tenant looks like. */
  readonly tenant: RegExp
}

/** E9: a server that refuses the `resource` parameter (RFC 8707). */
export type NoResourceProfile = {
  readonly id: string
  readonly exception: 'E9'
  readonly origin: string
  /** The issuers it covers, as paths on `origin`; a `{tenantid}` stands for one concrete tenant. */
  readonly issuers: readonly string[]
  readonly tenant: RegExp
}

export type ProviderProfile = TemplateIssuerProfile | NoResourceProfile

/** The profiles a deployment carries: two, each a named security exception (N41). */
export const PROVIDER_PROFILES: readonly ProviderProfile[] = [MICROSOFT_ENTRA_TEMPLATE_ISSUER, MICROSOFT_V2_NO_RESOURCE]

const TENANT = '{tenantid}'

/** A template path as an exact pattern whose one group is the tenant (any characters but `/`). */
function pathPattern(template: string): RegExp {
  const parts = template.split(TENANT).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${parts.join('([^/]+)')}$`)
}

/** The issuer's origin and path, or null when it isn't a plain https address (no user, query or fragment). */
function partsOf(issuer: string): { origin: string; path: string } | null {
  try {
    const u = new URL(issuer)
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return null
    return { origin: u.origin, path: u.pathname }
  } catch {
    return null
  }
}

/** The concrete tenant `path` names under `template`, or null (no match, a shared name, or not a tenant). */
function tenantIn(template: string, path: string, tenant: RegExp, shared: readonly string[]): string | null {
  if (template.split(TENANT).length !== 2) return null
  const m = pathPattern(template).exec(path)
  const t = m?.[1]
  return t !== undefined && !shared.includes(t) && tenant.test(t) ? t : null
}

/** An E8 match for a connection: the profile, its published template (full), the tenant, and where discovery may go. */
export type TemplateMatch = {
  readonly profile: TemplateIssuerProfile
  readonly published: string
  readonly tenant: string
  readonly issuer: string
  readonly discovery: readonly string[]
}

/**
 * The E8 profile the connection's confirmed issuer falls under, or null (every other server). The issuer must sit on
 * the profile's pinned origin, under one of its templates, with a concrete tenant.
 */
export function templateIssuerFor(issuer: string, profiles: readonly ProviderProfile[]): TemplateMatch | null {
  const at = partsOf(issuer)
  if (at === null) return null
  for (const p of profiles) {
    if (p.exception !== 'E8' || p.origin !== at.origin) continue
    for (const template of p.templates) {
      const tenant = tenantIn(template, at.path, p.tenant, p.shared)
      if (tenant === null) continue
      const concrete = `${p.origin}${template.replace(TENANT, () => tenant)}`
      // The issuer is exactly the template with its tenant (no other spelling of the same address).
      if (concrete !== issuer) continue
      return { profile: p, published: `${p.origin}${template}`, tenant, issuer: concrete, discovery: p.shared.map(s => `${p.origin}${template.replace(TENANT, () => s)}`) }
    }
  }
  return null
}

/**
 * E8's check on what discovery found: the resource metadata named one of the profile's shared discovery addresses and
 * the metadata there publishes exactly that profile's template. Answers the issuer a sign-in binds (the template with
 * the connection's tenant, which `iss` is then compared with exactly), or null.
 */
export function templateIssuerOf(match: TemplateMatch, authorizationServerUrl: string, publishedIssuer: string): string | null {
  if (!match.discovery.includes(authorizationServerUrl)) return null
  if (publishedIssuer !== match.published) return null
  return match.published.replace(TENANT, () => match.tenant)
}

/** E9: whether a sign-in bound to this issuer leaves `resource` out. True only for an issuer a named profile lists. */
export function omitsResource(issuer: string, profiles: readonly ProviderProfile[]): boolean {
  const at = partsOf(issuer)
  if (at === null) return false
  return profiles.some(p => {
    if (p.exception !== 'E9' || p.origin !== at.origin) return false
    return p.issuers.some(path => {
      if (!path.includes(TENANT)) return path === at.path && `${p.origin}${path}` === issuer
      const tenant = tenantIn(path, at.path, p.tenant, [])
      return tenant !== null && `${p.origin}${path.replace(TENANT, () => tenant)}` === issuer
    })
  })
}
