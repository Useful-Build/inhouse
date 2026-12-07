// The product Worker's access config (p2-design section 2): the JSON var `INHOUSE_ACCESS`, parsed once per isolate.
// It holds no secrets (`aud` tags and client ids aren't secret). An invalid config makes every /api/* request 503
// `unavailable` and logs one line: the Worker fails closed, never open. This schema is what the Worker accepts at run
// time, test build included (`http://*.localhost` origins); what a deployable config must also meet (https only, an
// Access team domain, no workers.dev or preview hosts) is scripts/check-product-config.mjs.
import { z } from 'zod'

/** An origin with nothing after it: `https://host[:port]`, as `new URL(x).origin` prints it. */
const OriginSchema = z.string().refine(s => {
  try {
    const u = new URL(s)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === s
  } catch {
    return false
  }
}, { message: 'not a bare http(s) origin' })

/** An Access application's audience tag: 64 lower-case hex. */
const AudSchema = z.string().regex(/^[0-9a-f]{64}$/, { message: 'aud must be 64 lower-case hex' })

/** Unknown keys fail closed. One Access application: every person and service token signs in through it. */
export const AccessConfigSchema = z.strictObject({
  /** The JWT issuer and the JWKS's home (`<teamDomain>/cdn-cgi/access/certs`); a bare https origin. */
  teamDomain: OriginSchema.refine(s => s.startsWith('https://'), { message: 'teamDomain must be https' }),
  /** Where the app is served; the request's host must equal this origin's host, and `Origin` must equal it exactly. */
  origin: OriginSchema,
  /** The JWT's `aud` must contain this. */
  aud: AudSchema,
  /**
   * Service token `common_name` (its client id, `<id>.access`) → which service it is; unknown ones are 401. A `Map`,
   * so a client id such as `toString` or `__proto__` can never reach the prototype.
   */
  serviceTokens: z.record(z.string().min(1), z.enum(['monitor', 'smoke', 'release'])).transform(o => new Map(Object.entries(o))),
})
export type AccessConfig = z.infer<typeof AccessConfigSchema>

let parsed: { raw: string | undefined; config: AccessConfig | null } | undefined

/**
 * `INHOUSE_ACCESS`, parsed once per isolate (again only if the var's text changes). Null when it's missing or invalid:
 * the caller answers 503 `unavailable` to every /api/* request. Logs one line per bad value, naming the failing paths only.
 */
export function loadAccessConfig(raw: string | undefined): AccessConfig | null {
  if (parsed && parsed.raw === raw) return parsed.config
  let config: AccessConfig | null = null
  let issues: string[]
  try {
    const result = AccessConfigSchema.safeParse(JSON.parse(raw ?? ''))
    if (result.success) config = result.data
    issues = result.success ? [] : result.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`)
  } catch {
    issues = ['(root): not JSON']
  }
  if (!config) console.error({ event: 'access_config_invalid', issues })
  parsed = { raw, config }
  return config
}
