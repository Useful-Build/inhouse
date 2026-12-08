// The known-server manifests: one line per server, matched by its exact endpoint. Read by detect
// and the check (connections/detect.ts, check.ts) and by prepare to pre-fill a binding's settings; the record's settings
// are the truth after that (connections/record.ts). A setting's effect on the wire is connections/settings.ts's.
// The functions below are the one reading of a manifest's hidden tools, fixed arguments, rules and scopes: the list
// (connections/drift.ts), every call (connections/call.ts) and the sign-in (oauth/flow.ts) use them and nothing else.
import { SLACK_MANIFEST } from './slack'
import type { FixedValue, McpManifest } from './types'

/** The reviewed servers in a deployable build. */
export const MANIFESTS: readonly McpManifest[] = [SLACK_MANIFEST]

/**
 * The manifests this build knows. The hub's TEST bundle adds the fixtures' (./fixtures.ts: a server with its own code
 * mode on an invented domain); the deployable bundle drops that branch and names no fixture domain here.
 */
export async function loadManifests(): Promise<readonly McpManifest[]> {
  if (__INHOUSE_HUB_TEST__) {
    const { FIXTURE_MANIFESTS } = await import('./fixtures')
    return [...MANIFESTS, ...FIXTURE_MANIFESTS]
  }
  return MANIFESTS
}

/** The manifest for exactly this endpoint, or null. Never an origin, prefix or normalised-away match. */
export function manifestFor(endpoint: string, manifests: readonly McpManifest[] = MANIFESTS): McpManifest | null {
  let href: string
  try {
    href = new URL(endpoint).href
  } catch {
    return null
  }
  return manifests.find(m => m.endpoint === href) ?? null
}

/**
 * The policies this deployment turns on, from hub config: `privateSearch` while `SLACK_PRIVATE_SEARCH` is exactly `on`
 * (the var the static Slack connector reads too). Anything else turns nothing on.
 */
export function enabledPolicies(env: Readonly<Record<string, unknown>>): string[] {
  return env.SLACK_PRIVATE_SEARCH === 'on' ? ['privateSearch'] : []
}

/** The tools hidden now: the manifest's list, less what an enabled policy shows. */
export function hiddenTools(m: McpManifest | null, policies: readonly string[]): ReadonlySet<string> {
  if (m === null || m.hidden === undefined) return new Set()
  const shown = new Set(policies.flatMap(p => (m.policies !== undefined && Object.hasOwn(m.policies, p) ? m.policies[p]!.shows : [])))
  return new Set(m.hidden.filter(n => !shown.has(n)))
}

/** The scopes a sign-in asks (the manifest's, plus each enabled policy's, sorted, once each), or null: the server's word. */
export function scopesOf(m: McpManifest | null, policies: readonly string[]): string[] | null {
  if (m === null || m.scopes === undefined) return null
  const extra = policies.flatMap(p => (m.policies !== undefined && Object.hasOwn(m.policies, p) ? m.policies[p]!.scopes : []))
  return [...new Set([...m.scopes, ...extra])].sort()
}

const fixedOf = (m: McpManifest | null, tool: string): Readonly<Record<string, FixedValue>> | null =>
  m !== null && m.fixed !== undefined && Object.hasOwn(m.fixed, tool) ? m.fixed[tool]! : null

/** A call's arguments with the tool's fixed ones set over whatever the caller sent. A new object; the caller's is untouched. */
export function withFixed(m: McpManifest | null, tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const fixed = fixedOf(m, tool)
  if (fixed === null) return args
  const out: Record<string, unknown> = { ...args }
  for (const [k, v] of Object.entries(fixed)) out[k] = Array.isArray(v) ? [...v] : v
  return out
}

/** The first argument that breaks the tool's rules (missing, not a string, or not a whole match), or null. */
export function ruleRefusal(m: McpManifest | null, tool: string, args: Record<string, unknown>): string | null {
  const rules = m !== null && m.rules !== undefined && Object.hasOwn(m.rules, tool) ? m.rules[tool]! : null
  if (rules === null) return null
  for (const [k, pattern] of Object.entries(rules)) {
    const v = Object.hasOwn(args, k) ? args[k] : undefined
    if (typeof v !== 'string' || !new RegExp(`^(?:${pattern})$`).test(v)) return k
  }
  return null
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * The input schema the model reads: the tool's fixed arguments taken out of its top-level `properties` and `required`,
 * so nothing invites a value the hub replaces. The definition's hash is of the server's own schema, so a change to a
 * fixed argument upstream is still a changed tool.
 */
export function withoutFixed(m: McpManifest | null, tool: string, schema: Record<string, unknown>): Record<string, unknown> {
  const fixed = fixedOf(m, tool)
  if (fixed === null) return schema
  const out: Record<string, unknown> = { ...schema }
  if (isObject(schema.properties)) out.properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => !Object.hasOwn(fixed, k)))
  if (Array.isArray(schema.required)) out.required = schema.required.filter(k => typeof k !== 'string' || !Object.hasOwn(fixed, k))
  return out
}
