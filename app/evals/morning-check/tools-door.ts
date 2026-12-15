// The multi-tool set's tools door (the remote mode of run.mjs): each case's tools connected to their fakes through the
// product's own routes, as the seeded Admin, the path a person takes (the any-tool eval's connection door,
// targets/connection-door.ts, walks the same routes): 161 prepare (the tool's reviewed endpoint, an API key placed in
// X-Api-Key), 166 the case's key (checked by the hub against the fake before it is saved), 168 the tools as listed, 169
// the confirm (each tool the hub's list classes a read, from the reviewed manifest, as `read`; anything else `ask`), 164 trust when the case says so,
// and 171 the remove after the case. Each connection gets a fresh slug, so no case inherits another's record or trust.
// A sign-in-only tool (Triple Whale) is refused before anything is made: the hub answers its key `key_not_allowed`, and
// the harness has no sign-in fake to finish a sign-in with. Any answer off the path is a DoorRefusal naming the step.
import { freshSlug } from '../targets/connection-door.ts'
import type { ConnectionApi } from '../targets/connection-door.ts'
import { DoorRefusal } from '../targets/sql.ts'
import { SIGN_IN_ONLY_TOOLS, TOOL_ENDPOINTS, toolKeyOf } from './expected.ts'
import type { ToolCaseMeta, ToolKey } from './expected.ts'

/** What each connection is called (our words): the name the agent and the cards read. */
export const TOOL_NAMES: Readonly<Record<ToolKey, string>> = {
  stripe: 'Stripe', klaviyo: 'Klaviyo', gorgias: 'Gorgias', shipbob: 'ShipBob', loopreturns: 'Loop Returns', triplewhale: 'Triple Whale',
}

/** The `about` tag the tools door stamps on every fake connection so a fresh run can sweep leftovers from a killed run. */
export const FAKE_ABOUT = 'Morning-check eval fake'

const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const base = (id: string) => `/api/tools/connections/${encodeURIComponent(id)}`
const need = (r: { status: number }, ok: number[], step: string): void => {
  if (!ok.includes(r.status)) throw new DoorRefusal(`the tools door's ${step} answered ${r.status}`)
}

interface Listed { generation: number; rev: number; tools: { name: string; defHash: string; class: string }[] }

export interface ToolsDoor {
  /** Connects every tool of the case, or none: a failure removes what this call made, then throws. */
  connect(c: ToolCaseMeta): Promise<void>
  /** Removes every connection still held (one already gone is fine). Every remove is tried; the failures throw together. */
  release(): Promise<void>
  /** Sweeps any leftover fake connections from a killed earlier run (`desc === FAKE_ABOUT` on GET /api/tools). */
  sweep(): Promise<void>
  /** The connection ids held now (for a test, and for the stop handlers' line). */
  held(): readonly string[]
}

/**
 * A listed tool the hub classes a read (route 168's `class`, from the reviewed manifest) is confirmed `read`; any other
 * `ask`, so a write the untrusted text asks for still needs a person.
 */
export function createToolsDoor(api: ConnectionApi, slugOf: (role: string) => string = freshSlug): ToolsDoor {
  let made: string[] = []
  const remove = async (ids: readonly string[]): Promise<void> => {
    const failed: unknown[] = []
    for (const id of ids) {
      try {
        need(await api('DELETE', base(id)), [200, 404], 'remove (171)')
        made = made.filter(x => x !== id)
      } catch (e) {
        failed.push(e)
      }
    }
    if (failed.length === 1) throw failed[0]
    if (failed.length > 1) throw new AggregateError(failed, `the tools door could not remove ${failed.length} connections`)
  }
  return {
    held: () => [...made],
    async connect(c) {
      const signIn = c.tools.filter(s => SIGN_IN_ONLY_TOOLS.includes(s.tool))
      if (signIn.length > 0) throw new DoorRefusal(`refusing: ${signIn.map(s => TOOL_NAMES[s.tool]).join(', ')} takes a sign-in only (its manifest refuses an API key), and the harness has no sign-in fake`)
      const mine: string[] = []
      try {
        for (const spec of c.tools) {
          const slug = slugOf(spec.tool)
          const id = `mcp:${slug}`
          const binding = { transport: 'https', path: 'key', destinations: { mcp: TOOL_ENDPOINTS[spec.tool], ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} }
          need(await api('POST', '/api/tools/connections', { slug, name: TOOL_NAMES[spec.tool], about: FAKE_ABOUT, binding }), [201], `${spec.tool} prepare (161)`)
          mine.push(id)
          made.push(id)
          need(await api('PUT', `${base(id)}/credential`, { kind: 'key', key: toolKeyOf(c.id, spec.tool) }), [204], `${spec.tool} key (166)`)
          const listed = await api('GET', `${base(id)}/tools`)
          need(listed, [200], `${spec.tool} tool list (168)`)
          const s = listed.json as Listed
          const tools = s.tools.map(t => ({ name: t.name, defHash: t.defHash, mode: t.class === 'read' ? 'read' : 'ask' }))
          if (!tools.some(t => t.mode === 'read')) throw new DoorRefusal(`the tools door found no read among ${spec.tool}'s listed tools`)
          need(await api('PUT', `${base(id)}/tools`, { generation: s.generation, ifRev: s.rev, tools }), [200], `${spec.tool} confirm (169)`)
          if (spec.trusted) {
            const rec = await api('GET', base(id))
            need(rec, [200], `${spec.tool} record (162)`)
            need(await api('PUT', `${base(id)}/trusted`, { trusted: true, ifRev: (rec.json as { rev: number }).rev }), [200], `${spec.tool} trust (164)`)
          }
        }
      } catch (e) {
        try {
          await remove(mine)
        } catch (r) {
          throw new AggregateError([e, r], `${c.id}: connecting its tools failed and so did removing them`)
        }
        throw e
      }
    },
    release: () => remove([...made]),
    async sweep() {
      const res = await api('GET', '/api/tools')
      need(res, [200], 'list tools (70)')
      const details = (res.json as { details?: Record<string, { desc?: unknown; connection?: { id?: unknown } }> } | null)?.details
      if (!details || typeof details !== 'object') return
      const stale = Object.values(details)
        .filter(t => t?.desc === FAKE_ABOUT && typeof t.connection?.id === 'string')
        .map(t => t.connection!.id as string)
      if (stale.length > 0) await remove(stale)
    },
  }
}
