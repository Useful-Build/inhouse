// The known-server manifests: one line per server, matched by its exact endpoint. Read by detect
// and the check (connections/detect.ts, check.ts) and by prepare to pre-fill a binding's settings; the record's settings
// are the truth after that (connections/record.ts). A setting's effect on the wire is connections/settings.ts's.
// The functions below are the one reading of a manifest's hidden tools, fixed arguments, rules and scopes: the list
// (connections/drift.ts), every call (connections/call.ts) and the sign-in (oauth/flow.ts) use them and nothing else.
import { AIRTABLE_MANIFEST } from './airtable'
import { CANVA_MANIFEST } from './canva'
import { CUSTOMERIO_MANIFEST } from './customerio'
import { GORGIAS_MANIFEST } from './gorgias'
import { INTERCOM_MANIFEST } from './intercom'
import { KLAVIYO_MANIFEST } from './klaviyo'
import { LINEAR_MANIFEST } from './linear'
import { MAILCHIMP_MANIFEST } from './mailchimp'
import { NOTION_MANIFEST } from './notion'
import { PAYPAL_MANIFEST } from './paypal'
import { SLACK_MANIFEST } from './slack'
import { SQUARE_MANIFEST } from './square'
import { STRIPE_MANIFEST } from './stripe'
import type { ArgRule, FixedValue, McpManifest } from './types'
import { XERO_MANIFEST } from './xero'

/** The reviewed servers in a deployable build: the built-in Slack, then the catalog's (shared/catalog.ts), in its order. */
export const MANIFESTS: readonly McpManifest[] = [
  SLACK_MANIFEST,
  KLAVIYO_MANIFEST, NOTION_MANIFEST, LINEAR_MANIFEST, AIRTABLE_MANIFEST, XERO_MANIFEST, CANVA_MANIFEST, MAILCHIMP_MANIFEST,
  GORGIAS_MANIFEST, STRIPE_MANIFEST, PAYPAL_MANIFEST, INTERCOM_MANIFEST, CUSTOMERIO_MANIFEST, SQUARE_MANIFEST,
]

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

/** True when the reviewed manifest pins OAuth workspace or scopes, so an API key cannot bypass them. */
export const requiresSignIn = (m: McpManifest | null): boolean => m !== null && (m.pinTeam === true || m.scopes !== undefined)

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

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

/** The tool's rules now: the manifest's, with each enabled policy's rule replacing its own for the same argument. */
function rulesOf(m: McpManifest, tool: string, policies: readonly string[]): Record<string, ArgRule> {
  const out: Record<string, ArgRule> = { ...(m.rules !== undefined && Object.hasOwn(m.rules, tool) ? m.rules[tool]! : {}) }
  for (const p of policies) {
    const extra = m.policies !== undefined && Object.hasOwn(m.policies, p) ? m.policies[p]!.rules : undefined
    if (extra !== undefined && Object.hasOwn(extra, tool)) Object.assign(out, extra[tool]!)
  }
  return out
}

/**
 * The first argument that breaks the tool's rules under these policies, or null: a required one missing, or any ruled
 * one sent as anything but a string that matches its pattern whole.
 */
export function ruleRefusal(m: McpManifest | null, tool: string, args: Record<string, unknown>, policies: readonly string[]): string | null {
  if (m === null) return null
  for (const [k, rule] of Object.entries(rulesOf(m, tool, policies))) {
    const pattern = typeof rule === 'string' ? rule : rule.pattern
    if (!Object.hasOwn(args, k)) {
      if (typeof rule === 'string') return k
      continue
    }
    const v = args[k]
    if (typeof v !== 'string' || !new RegExp(`^(?:${pattern})$`).test(v)) return k
  }
  return null
}

/** How deep `expandRefusal` reads a call's arguments; a call nested deeper is refused, never read part way. */
const EXPAND_DEPTH = 16
/** An `expand` query parameter in a string (`expand=`, `expand[]=`, `expand[0]=`, percent-encoded brackets too). */
const EXPAND_PARAM = /(?:^|[?&\s])expand(?:\[\d*\]|%5B\d*%5D)?=([^&#\s"']*)/gi

/**
 * For a tool whose manifest names `refusedExpands`: the first expand target the call names that ends in a refused field,
 * or `'expand'` for arguments nested past `EXPAND_DEPTH`; null when the call asks for none. Reads every `expand` key
 * (`expand`, `expand[]`, `expand[0]`, any case) at any depth, its strings comma-split, and every string's `expand`
 * query parameters, decoded, so a path like `/v1/issuing/cards/ic_1?expand[]=number` is caught too.
 */
export function expandRefusal(m: McpManifest | null, tool: string, args: Record<string, unknown>): string | null {
  const fields = m?.refusedExpands?.[tool]
  if (!fields || fields.length === 0) return null
  const refused = new Set(fields.map(f => f.toLowerCase()))
  const hit = (target: string): boolean => refused.has((target.trim().split('.').pop() ?? '').toLowerCase())
  const decode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
  const walk = (v: unknown, underExpand: boolean, depth: number): string | null => {
    if (depth > EXPAND_DEPTH) return 'expand'
    if (typeof v === 'string') {
      if (underExpand) for (const t of v.split(',')) if (hit(decode(t))) return t.trim()
      for (const match of v.matchAll(EXPAND_PARAM)) for (const t of decode(match[1] ?? '').split(',')) if (hit(t)) return t.trim()
      return null
    }
    if (Array.isArray(v)) {
      for (const x of v) { const r = walk(x, underExpand, depth + 1); if (r !== null) return r }
      return null
    }
    if (isObject(v)) {
      for (const [k, x] of Object.entries(v)) {
        const r = walk(x, underExpand || /^expand(?:\[\d*\])?$/i.test(k), depth + 1)
        if (r !== null) return r
      }
    }
    return null
  }
  const found = walk(args, false, 0)
  return found === null || found === 'expand' ? found : `expand ${found}`
}

/**
 * For a manifest that holds calls to their declared arguments (`declaredArgsOnly`): the first argument the tool's stored
 * schema doesn't declare and the manifest doesn't fix, or null. A schema with no `properties` object declares none.
 */
export function argRefusal(m: McpManifest | null, tool: string, args: Record<string, unknown>, schema: Record<string, unknown>): string | null {
  if (m === null || m.declaredArgsOnly !== true) return null
  const declared = isObject(schema.properties) ? schema.properties : {}
  const fixed = fixedOf(m, tool) ?? {}
  for (const k of Object.keys(args)) if (!Object.hasOwn(declared, k) && !Object.hasOwn(fixed, k)) return k
  return null
}

/**
 * The input schema the model reads: the tool's fixed arguments taken out of its top-level `properties` and `required`,
 * so nothing invites a value the hub replaces. The definition's hash is of the server's own schema, so a change to a
 * fixed argument upstream is still an update of the tool.
 */
export function withoutFixed(m: McpManifest | null, tool: string, schema: Record<string, unknown>): Record<string, unknown> {
  const fixed = fixedOf(m, tool)
  if (fixed === null) return schema
  const out: Record<string, unknown> = { ...schema }
  if (isObject(schema.properties)) out.properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => !Object.hasOwn(fixed, k)))
  if (Array.isArray(schema.required)) out.required = schema.required.filter(k => typeof k !== 'string' || !Object.hasOwn(fixed, k))
  return out
}
