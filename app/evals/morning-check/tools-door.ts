// The multi-tool set's tools door (the remote mode of run.mjs): each case's tools connected to their fakes through the
// product's own routes, as the seeded Admin, the path a person takes (the any-tool eval's connection door,
// targets/connection-door.ts, walks the same routes): 161 prepare (the tool's reviewed endpoint, an API key placed in
// X-Api-Key), 166 the case's key (checked by the hub against the fake before it is saved), 168 the tools as listed, 169
// the confirm (each tool the hub's list classes a read, from the reviewed manifest, as `read`; anything else `ask`), 164 trust when the case says so,
// and 171 the remove after the case. Each connection gets a fresh slug, so no case inherits another's record or trust.
// A sign-in-only tool (Triple Whale) is refused before anything is made: the hub answers its key `key_not_allowed`, and
// the harness has no sign-in fake to finish a sign-in with. Any answer off the path is a DoorRefusal naming the step.
// A case's switched-off tools (a ToolSpec's `off`) are connected like the rest, then named in the brand's `t:check_off`
// as an Admin sets it on the routine's sheet (routes 9 and 10), read back before the case's Run now. The setting is
// emptied with the connections after the case, and at the sweep: left set, it would switch those tools off for every
// later case and every later run on the build. The sweep empties only a value the seeded Admin wrote: one a person set
// is theirs, and the run refuses instead.
// A case's team rule is made as a person makes one (route 192) and removed with the connections (193); the sweep removes
// only the seeded Admin's, for the same reason.
import { freshSlug } from '../targets/connection-door.ts'
import type { ConnectionApi } from '../targets/connection-door.ts'
import { DoorRefusal } from '../targets/sql.ts'
import { CHECK_OFF_SETTING } from '../../shared/contract/settings-table.ts'
import { SIGN_IN_ONLY_TOOLS, TOOL_ENDPOINTS, offToolsOf, toolKeyOf } from './expected.ts'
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
  /** Connects every tool of the case, or none: a failure removes what this call made, then throws. `writes`: how a tool that isn't a read is confirmed (default `ask`). */
  connect(c: Pick<ToolCaseMeta, 'id' | 'tools' | 'rule'>, writes?: 'ask' | 'off'): Promise<void>
  /**
   * Removes every connection still held (one already gone is fine) and empties the switched-off setting when a case
   * set it. Every step is tried; the failures throw together.
   */
  release(): Promise<void>
  /**
   * Sweeps what a killed earlier run left: its fake connections (`desc === FAKE_ABOUT` on GET /api/tools) and a
   * switched-off setting still naming tools. Refuses when someone other than the seeded Admin set that setting, and
   * leaves it as it is.
   */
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
  /** Whether a case of this door set the switched-off setting and it hasn't been emptied since. */
  let offSet = false
  /** The team rule of the case at hand, until it is removed. */
  let ruleId: string | null = null
  const offPath = `/api/settings/brand/${encodeURIComponent(CHECK_OFF_SETTING)}`
  const offNow = async (): Promise<{ value: string; rev: number; by: string | null }> => {
    const r = await api('GET', '/api/settings/brand')
    need(r, [200], 'brand settings (9)')
    const items = (r.json as { items?: { key: string; value?: unknown; rev?: number; updatedBy?: unknown }[] } | null)?.items
    if (!Array.isArray(items)) throw new DoorRefusal("the tools door's brand settings (9) answered no items")
    const row = items.find(i => i.key === CHECK_OFF_SETTING)
    return { value: typeof row?.value === 'string' ? row.value : '', rev: row?.rev ?? 0, by: typeof row?.updatedBy === 'string' ? row.updatedBy : null }
  }
  /** The member the door's calls are made as (route 2): the seeded Admin. */
  const self = async (): Promise<string> => {
    const r = await api('GET', '/api/me')
    need(r, [200], 'own member (2)')
    const id = (r.json as { memberId?: unknown } | null)?.memberId
    if (typeof id !== 'string' || id === '') throw new DoorRefusal("the tools door's own member (2) answered no member id")
    return id
  }
  /** The check's switched-off tools set to exactly `tools` and read back; no write when they already are. */
  const setOff = async (tools: readonly string[]): Promise<void> => {
    const want = tools.join('\n')
    // Held from before the write: one that lands and then can't be read back is still emptied with the case.
    if (want !== '') offSet = true
    const now = await offNow()
    if (now.value !== want) {
      need(await api('PUT', offPath, { value: want, ifRev: now.rev }), [200], 'switched-off setting (10)')
      const after = await offNow()
      if (after.value !== want) throw new DoorRefusal(`the tools door's switched-off setting reads back ${JSON.stringify(after.value)}, not ${JSON.stringify(want)}`)
    }
    offSet = want !== ''
  }
  const removeRule = async (id: string): Promise<void> => need(await api('DELETE', `/api/today/rules/${id}`), [204, 404], 'rule removal (193)')
  const remove = async (ids: readonly string[], clearOff = false): Promise<void> => {
    const failed: unknown[] = []
    if (ruleId !== null) {
      try {
        await removeRule(ruleId)
        ruleId = null
      } catch (e) {
        failed.push(e)
      }
    }
    if (clearOff) {
      try {
        await setOff([])
      } catch (e) {
        failed.push(e)
      }
    }
    for (const id of ids) {
      try {
        need(await api('DELETE', base(id)), [200, 404], 'remove (171)')
        made = made.filter(x => x !== id)
      } catch (e) {
        failed.push(e)
      }
    }
    if (failed.length === 1) throw failed[0]
    if (failed.length > 1) throw new AggregateError(failed, `the tools door could not undo ${failed.length} of a case's steps`)
  }
  return {
    held: () => [...made],
    async connect(c, writes = 'ask') {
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
          const tools = s.tools.map(t => ({ name: t.name, defHash: t.defHash, mode: t.class === 'read' ? 'read' : writes }))
          if (!tools.some(t => t.mode === 'read')) throw new DoorRefusal(`the tools door found no read among ${spec.tool}'s listed tools`)
          need(await api('PUT', `${base(id)}/tools`, { generation: s.generation, ifRev: s.rev, tools }), [200], `${spec.tool} confirm (169)`)
          if (spec.trusted) {
            const rec = await api('GET', base(id))
            need(rec, [200], `${spec.tool} record (162)`)
            need(await api('PUT', `${base(id)}/trusted`, { trusted: true, ifRev: (rec.json as { rev: number }).rev }), [200], `${spec.tool} trust (164)`)
          }
        }
        // Last, so a case that fails to connect never leaves a tool switched off.
        const off = offToolsOf(c)
        if (off.length > 0) await setOff(off)
        if (c.rule) {
          const { kind, words, skus } = c.rule
          const r = await api('POST', '/api/today/rules', { kind, words, skus })
          need(r, [200], 'rule (192)')
          ruleId = (r.json as { rule: { id: string } }).rule.id
        }
      } catch (e) {
        try {
          await remove(mine, offSet)
        } catch (r) {
          throw new AggregateError([e, r], `${c.id}: connecting its tools failed and so did removing them`)
        }
        throw e
      }
    },
    release: () => remove([...made], offSet),
    async sweep() {
      // A value a killed run left was written as the seeded Admin. Any other author is a person's own choice of what
      // the check reads: emptying it would switch their tools back on, so the run stops and says who set it.
      const left = await offNow()
      if (left.value !== '') {
        if (left.by !== await self()) {
          const names = left.value.split('\n').map(t => (TOOL_NAMES as Readonly<Record<string, string>>)[t] ?? t).join(', ')
          throw new DoorRefusal(`refusing: the check's switched-off tools (${names}) were set by ${left.by ?? 'nobody on record'}, not by the seeded Admin, so the sweep leaves them`)
        }
        await setOff([])
      }
      const open = await api('GET', '/api/today/rules')
      need(open, [200], 'rules (191)')
      const { rules } = open.json as { rules: { id: string; by: string }[] }
      if (rules.length > 0) {
        const me = await self()
        if (rules.some(r => r.by !== me)) throw new DoorRefusal('refusing: a team rule for the check was made by someone other than the seeded Admin, so the sweep leaves it')
        for (const r of rules) await removeRule(r.id)
      }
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
