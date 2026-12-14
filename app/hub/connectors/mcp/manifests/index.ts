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
/** An argument name, or a pair's name, that asks for an expand: `expand`, `expand[]`, `expand[0]`, any case. */
const EXPAND_NAME = /^\s*expand\s*(?:\[\s*\d*\s*\])?\s*$/i
/** An `expand` parameter inside a string (a path, a query, a form body): after any non-word character or the start. */
const EXPAND_PARAM = /(?:^|[^a-z0-9_])expand\s*(?:\[\s*\d*\s*\])?\s*=([^&;#"'\\]*)/gi

/** A string as the server may finally read it: `+` as a space and every `%XX` decoded, again until it stops changing. */
function decodedFully(s: string): string {
  let now = s
  for (let i = 0; i < 8; i++) {
    const next = now.replace(/\+/g, ' ').replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    if (next === now) break
    now = next
  }
  return now
}

/**
 * For a tool whose manifest names `refusedExpands`: `expand <field>` for the first refused field the call asks the
 * server to expand, `expand` for arguments nested past `EXPAND_DEPTH`, or null. The argument shape is the server's, so
 * every string and key is read as the server may finally read it (fully decoded), and found wherever it names an
 * expand: a key named `expand` at any depth, a name/value pair or list whose name is `expand`, an `expand` parameter in
 * any string (a path like `/v1/issuing/cards/ic_1?expand[]=number`), and JSON inside a string, read as its own value.
 * A target is refused by its last segment (`number` refuses `number` and `data.number`), any case.
 */
export function expandRefusal(m: McpManifest | null, tool: string, args: Record<string, unknown>): string | null {
  const fields = m?.refusedExpands && Object.hasOwn(m.refusedExpands, tool) ? m.refusedExpands[tool] : undefined
  if (!Array.isArray(fields) || fields.length === 0) return null
  const refusedField = (target: string): string | null => {
    const last = target.replace(/[[\]"'{}()\s]/g, '').split('.').pop()?.toLowerCase() ?? ''
    return fields.find(f => f.toLowerCase() === last) ?? null
  }
  const inTargets = (text: string): string | null => {
    for (const t of text.split(/[,;\s]+/)) { const f = refusedField(t); if (f !== null) return f }
    return null
  }
  const isExpandName = (v: unknown): boolean => typeof v === 'string' && EXPAND_NAME.test(decodedFully(v))
  const walk = (v: unknown, underExpand: boolean, depth: number): string | null => {
    if (depth > EXPAND_DEPTH) return 'expand'
    if (typeof v === 'string') {
      const text = decodedFully(v)
      if (underExpand) { const f = inTargets(text); if (f !== null) return f }
      for (const match of text.matchAll(EXPAND_PARAM)) { const f = inTargets(decodedFully(match[1] ?? '')); if (f !== null) return f }
      const t = text.trim()
      if (t.startsWith('{') || t.startsWith('[') || t.startsWith('"')) {
        let parsed: unknown
        try { parsed = JSON.parse(t) } catch { return null }
        return walk(parsed, underExpand, depth + 1)
      }
      return null
    }
    if (Array.isArray(v)) {
      // A pair or list whose first item names the expand (`["expand[]", "number"]`) puts the rest under it.
      const named = underExpand || v.some(isExpandName)
      for (const x of v) { const r = walk(x, named, depth + 1); if (r !== null) return r }
      return null
    }
    if (isObject(v)) {
      // A name/value pair (`{ name: "expand[]", value: "number" }`) puts its other values under the expand.
      const pair = Object.values(v).some(isExpandName)
      for (const [k, x] of Object.entries(v)) {
        const r = walk(x, underExpand || pair || EXPAND_NAME.test(decodedFully(k)), depth + 1)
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
