// Turns, runs and traces: routes 29 to 33.
//
// Route 29 resolves the turn first (4.9): the owner check (another person's chat is 404 before `requireObject`, a
// deleted one too), the model from the picker's id and the brand's brand and technical settings (unknown → 400, off or
// unpriced → 403 `model_off`), the effort, the side model, `maxTurns`, WebFetch's hosts and web search; then the BrandAgent admits it (4.3)
// and answers at once, never waiting for placement. Attachments are checked by the BrandAgent against the stored input
// rows (`files.inputsOf`), never taken from the client's names.
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import { RunIdSchema } from '../../shared/contract/chat-ids.ts'
import { SendTurnInputSchema, TurnIdSchema } from '../../shared/contract/runs.ts'
import type { ActiveRuns } from '../../shared/contract/runs.ts'
import { DEFAULT_MAX_TURNS, MAX_TURNS, parseHostlist, webFetchMode, webFetchOn, webSearchOn } from '../../shared/contract/settings-table.ts'
import { apiError, apiJson } from '../http.ts'
import { readCapped, storesOf, writer } from '../db/handler-kit.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { mayReadRoutineTrace } from '../routines/store.ts'
import { BRAND_OWNER } from '../db/settings.ts'
import { CATALOG, resolveModel } from '../model/catalog.ts'
import type { CatalogModel, ModelRefusal, SettingsView } from '../model/catalog.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { Actor, RunScope } from '../do/brand-agent/ports.ts'
import type { Principal } from '../auth/index.ts'
import type { Stores } from '../db/stores.ts'
import type { Effort } from '../../shared/contract/common.ts'
import type { Handler, HandlerContext } from '../routes.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'

/** Route 29's body cap. */
export const SEND_BODY_MAX_BYTES = 1024 * 1024

/** The member a turn route acts for: a person or the smoke member (the matrix lets no one else through). */
export function actorOf(p: Principal): Actor | null {
  if (p.kind === 'person') return { kind: 'person', memberId: p.memberId }
  if (p.kind === 'service' && p.name === 'smoke') return { kind: 'service', memberId: p.memberId }
  return null
}

async function readJson(request: Request, max: number): Promise<unknown> {
  const bytes = await readCapped(request, max)
  if (bytes === null) return undefined
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
}

export const refused = (r: { refused: { code: Parameters<typeof apiError>[0]; reason?: string } }) =>
  apiError(r.refused.code, r.refused.reason === undefined ? {} : { reason: r.refused.reason })

/** What route 29 resolves from the picker's model id and the brand's brand and technical settings. */
export interface ResolvedTurn {
  /** The turn model's API id, its picker id, its effort and the engine's background model. */
  model: string
  pickerId: string
  effort: Effort
  sideModel: string
  maxTurns: number
  /**
   * The hosts WebFetch may reach: exactly `t:webfetch`'s list in `list` mode; null (any public host) in `open` mode, which
   * an Admin's `t:webfetch_mode` sets (no mode is `list`: the egress
   * keeps every other check and decides by the live mode); none at all while an Admin has reading web pages off
   * (`t:webfetch_on`).
   */
  webFetchDomains: string[] | null
  /** Whether an Admin has reading web pages on (`t:webfetch_on`): false is why `webFetchDomains` is empty, for the prompt's web line (v9). */
  webFetchOn: boolean
  /**
   * List mode with reading web pages on, so the exact links the person types in this message may be read once in
   * the turn (the BrandAgent picks them from the message text alone, typed-links.ts). False in `open` mode (every public
   * host is already reachable) and while reading is off.
   */
  webFetchTyped: boolean
  /** Web search: on only when the brand's `t:websearch` switch is stored true (an Admin's); new brands seed it on, missing row stays off. */
  webSearch: boolean
  /**
   * The API id the `researcher` helper runs on (`analyst` inherits `model`): Sonnet when the turn runs Opus
   * or Fable and Sonnet is on and priced for the brand, else the turn's own model. Sent to the runner with the helpers
   * and carried by the turn's run grant, so the egress lets this model through too.
   */
  subagentModel: string
}

/** The picker ids whose turns hand `researcher` to Sonnet: the two models that cost more than it. */
const SUBAGENT_DOWNGRADE_FROM: readonly string[] = ['opus', 'fable']
/** The picker id `researcher` moves to. */
export const SUBAGENT_PICKER_ID = 'sonnet'

/** The choice, from the turn's resolved model and the brand's settings: the cheaper Sonnet when it's on, else the turn's model. */
export function pickSubagentModel(turn: CatalogModel, settings: SettingsView, catalog: readonly CatalogModel[] = CATALOG): string {
  if (!SUBAGENT_DOWNGRADE_FROM.includes(turn.id)) return turn.apiId
  const sonnet = resolveModel(SUBAGENT_PICKER_ID, settings, catalog)
  return 'refused' in sonnet ? turn.apiId : sonnet.model.apiId
}

/**
 * Route 29's model and settings resolution, the one function the route and a due-task handler
 * call: unknown model → `invalid`; switched off or unpriced → `forbidden`/`model_off`; the effort and side model from
 * the catalogue and `tm:<id>:*`; `maxTurns` from `t:max_turns` (else `DEFAULT_MAX_TURNS`); WebFetch's hosts from `t:webfetch` in `list` mode (a
 * stored value that breaks the rule: none, fail closed); any public host, null, in `open` mode (`webFetchMode`: only when
 * stored so, by an Admin; no mode is the list); none while `t:webfetch_on` is off); web search only when
 * `t:websearch` is stored true (`webSearchOn`; new brands seed it on, missing row stays off); the helpers' model (`pickSubagentModel`). The web switches are brand settings (an
 * Admin's) and the rest technical, so both scopes are read.
 */
export async function resolveTurnSettings(
  settingsStore: Pick<Stores['settings'], 'list'>, pickerId: string, catalog: readonly CatalogModel[] = CATALOG,
): Promise<ResolvedTurn | { refused: ModelRefusal }> {
  const settings: Record<string, string | boolean | null> = {}
  const [brand, technical] = await Promise.all([settingsStore.list(BRAND_OWNER, 'brand'), settingsStore.list(BRAND_OWNER, 'technical')])
  for (const s of [...brand, ...technical]) settings[s.key] = s.value as string | boolean | null
  const resolved = resolveModel(pickerId, settings as SettingsView, catalog)
  if ('refused' in resolved) return resolved
  const maxTurnsSetting = settings['t:max_turns']
  const maxTurns = typeof maxTurnsSetting === 'string' && (MAX_TURNS as readonly string[]).includes(maxTurnsSetting) ? Number(maxTurnsSetting) : Number(DEFAULT_MAX_TURNS)
  const hostSetting = settings['t:webfetch']
  // No row, or a reset (`null`, what route 10 stores for `{ value: null }`), is no host. A row that is text but breaks
  // the rule is no host and no typed link (fail closed). Valid JSON of another type (a boolean, say) is broken too, never
  // "missing", and reaches no website even beside `open`, as the egress refuses it (`storedFetchMode`).
  const wrongType = hostSetting !== undefined && hostSetting !== null && typeof hostSetting !== 'string'
  const hosts = typeof hostSetting === 'string' ? parseHostlist(hostSetting) : wrongType ? null : []
  // A stored list that no longer parses (one host a newer rule refuses turns the whole list off) is logged on each
  // turn it turns off, with its size only (never the hosts), so an Admin can see why the brand's sites stopped working.
  if (hosts === null) {
    console.error({ event: 'webfetch_list_unparsed', type: typeof hostSetting, lines: typeof hostSetting === 'string' ? hostSetting.split('\n').length : null })
  }
  const on = webFetchOn(settings['t:webfetch_on'])
  const listMode = webFetchMode(settings['t:webfetch_mode']) !== 'open'
  const webFetchDomains = !on || wrongType ? [] : !listMode ? null : (hosts ?? [])
  // A host list that breaks the rule is no host and no typed link either (fail closed).
  const webFetchTyped = on && listMode && hosts !== null
  const webSearch = webSearchOn(settings['t:websearch'])
  const subagentModel = pickSubagentModel(resolved.model, settings as SettingsView, catalog)
  return { model: resolved.model.apiId, pickerId: resolved.model.id, effort: resolved.effort, sideModel: resolved.sideApiId, maxTurns, webFetchDomains, webFetchOn: on, webFetchTyped, webSearch, subagentModel }
}

/** Route 29 over a given catalogue (tests pass a priced copy; the route uses the shipped one). */
export function sendTurnWith(catalog: readonly CatalogModel[]): Handler {
  return async (c: HandlerContext) => {
    const by = actorOf(c.principal)
    if (!by) return apiError('forbidden')
    const chatId = ChatIdSchema.safeParse(c.params.id)
    if (!chatId.success) return apiError('not_found')
    const body = SendTurnInputSchema.safeParse(await readJson(c.request, SEND_BODY_MAX_BYTES))
    if (!body.success) return apiError('invalid')
    const stores = storesOf(c)
    // A new chat's first turn carries the chat's title and doesn't wait for the chat's own save (route 23): it saves the
    // chat with that route's insert, which leaves a chat that is there as it is. So a save and a turn racing for one id make
    // one row, and another person's id stays theirs and answers 404 below. The title is the chat's, never the turn's.
    const { title, ...input } = body.data
    // The chat's owner and the brand's settings are read together (`START_PARALLEL`): the settings are the brand's, not
    // the chat's, so reading them early tells no one anything. They are judged in this order either way: a chat that
    // isn't the caller's is 404 whatever the settings read says.
    const owner = title === undefined ? stores.chats.ownerOf(chatId.data) : stores.chats.create({ id: chatId.data, title }, writer(c))
    const early = SPEED_SWITCHES.START_PARALLEL ? resolveTurnSettings(stores.settings, input.model, catalog) : null
    // A settings read that fails is still thrown below, once the chat is the caller's; this only keeps it from
    // counting as unhandled while the owner is judged first (or when the chat answers 404 and it is never awaited).
    early?.catch(() => {})
    // Prefilter: another person's chat (or a deleted one, or none) is 404, before the object check.
    const chat = await owner
    if (!chat || chat.ownerId !== by.memberId || chat.deleted) return apiError('not_found')
    c.access.requireObject({ ownerId: chat.ownerId })
    // Its answers go to the thread, where others may read them, so what's asked has to be asked there too. Also while Inhouse
    // is off in Slack: it may be on again before the answer is there.
    if (await stores.slack.placeOf(chatId.data) !== undefined) return apiError('conflict', { reason: 'in_slack' })
    const resolved = await (early ?? resolveTurnSettings(stores.settings, input.model, catalog))
    if ('refused' in resolved) return refused(resolved)
    const answer = await brandAgent(c.env).submitTurn({ chatId: chatId.data, input, by, ...resolved, requestId: c.requestId })
    return 'refused' in answer ? refused(answer) : apiJson(answer)
  }
}

/** Route 29, `POST /api/chats/:id/turns` (body cap 1 MiB). */
export const sendTurn: Handler = sendTurnWith(CATALOG)

/** Routes 30 and 31: another person's turn is 404 before the object check; then the BrandAgent acts on it. */
function turnAction(act: 'interrupt' | 'stop'): Handler {
  return async (c: HandlerContext) => {
    const by = actorOf(c.principal)
    if (!by) return apiError('forbidden')
    const turnId = TurnIdSchema.safeParse(c.params.turnId)
    if (!turnId.success) return apiError('not_found')
    const agent = brandAgent(c.env)
    const owner = await agent.turnOwner(turnId.data)
    if (owner !== by.memberId) return apiError('not_found')
    c.access.requireObject({ ownerId: owner })
    const answer = act === 'interrupt' ? await agent.interrupt(turnId.data, by) : await agent.stop(turnId.data, by)
    return 'refused' in answer ? refused(answer) : apiJson(answer)
  }
}

/** Route 30, `POST /api/turns/:turnId/interrupt`: the SDK interrupt (a queued turn is cancelled). */
export const interruptTurn: Handler = turnAction('interrupt')
/** Route 31, `POST /api/turns/:turnId/stop`: the hard stop of that turn only. */
export const stopTurn: Handler = turnAction('stop')
/**
 * Whose runs a read covers (routes 32 and 33): a person's or the smoke member's own, an Admin's included. Nobody reads
 * another person's runs (one door); the matrix already refuses everyone else, refused here too, fail closed.
 */
function scopeOf(c: HandlerContext): RunScope | Response {
  const by = actorOf(c.principal)
  return by ? { owner: by.memberId } : apiError('forbidden')
}

/** Route 32, `GET /api/runs/active`: `{ runs }`, the live runs and the ended ones not yet in D1, in the caller's scope. */
export const activeRuns: Handler = async (c: HandlerContext) => {
  const scope = scopeOf(c)
  if (scope instanceof Response) return scope
  const runs = await brandAgent(c.env).activeRuns(scope)
  // A list filtered by owner checks the caller's own object.
  c.access.requireObject({ ownerId: scope.owner })
  const body: ActiveRuns = { runs }
  return apiJson(body)
}

/** Route 33, `GET /api/traces/:id` (a run or a turn id): another person's is 404 before the object check. */
export const getTrace: Handler = async (c: HandlerContext) => {
  const scope = scopeOf(c)
  if (scope instanceof Response) return scope
  const id = c.params.id
  if (!RunIdSchema.safeParse(id).success && !TurnIdSchema.safeParse(id).success) return apiError('not_found')
  let trace = await brandAgent(c.env).getTrace(id, scope)
  // A routine run's chat is the routine principal's (`m_system`), so a person's scope misses it. One door: it is read
  // only by the routine's creator, or by an Admin when the routine is a system one (`mayReadRoutineTrace`). Anyone else,
  // and another person's chat, stays 404.
  if (!trace && c.principal.kind === 'person') {
    const run = await storesOf(c).routines.routineRunOf(id)
    if (run !== null && mayReadRoutineTrace(run.creatorId, { memberId: c.principal.memberId, admin: c.principal.role === 'admin' })) {
      const read = await brandAgent(c.env).getTrace(id, { owner: SYSTEM_MEMBER_ID })
      // The turn's text is the routine's own instructions to the agent, never the screen's: its name and time say what ran.
      trace = read && { ...read, title: run.name, ranAtMs: run.atMs }
    }
  }
  if (!trace) return apiError('not_found')
  c.access.requireObject({ ownerId: scope.owner })
  return apiJson(trace)
}
