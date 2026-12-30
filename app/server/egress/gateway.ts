// Where the model route's calls go (p3-design 8.2): the house AI Gateway in every deployment, the scripted model in the
// test build only. One other upstream exists, for one image model (`imageUpstream` says why), and no worker calls the gateway
// (the orchestrator's live check proves it).
// Besides the model route, one caller: the Worker's own draft of a connection's about line
// (api/tool-connections/draft-about.ts), a single small call outside any turn.
//
// AI Gateway, docs read 2026-11-20:
// - Workers binding (/ai-gateway/integrations/worker-binding-methods/): `env.AI.gateway(id).getUrl(provider)` "Returns
//   the base URL for your AI Gateway ... the provider-specific endpoint", e.g. `.../v1/<account>/<gateway>/anthropic`.
// - Anthropic provider (/ai-gateway/usage/providers/anthropic/): append `/v1/messages`; with stored keys (BYOK) "Omit
//   `x-api-key` and send only `cf-aig-authorization` with your gateway token"; "Require provider credentials" (a gateway
//   setting, no header) refuses a request with no stored key (error 2044) instead of falling back to Unified Billing.
// - Authentication (/ai-gateway/configuration/authentication/): provider-native endpoints take `cf-aig-authorization`;
//   its value is `Bearer <token>` (the Anthropic provider page's example).
// - Logging (/ai-gateway/observability/logging/): `cf-aig-collect-log-payload: false`, "Payload storage is skipped.
//   Metadata-only log entries are still saved."
// - Caching (/ai-gateway/features/caching/): `cf-aig-skip-cache: true`.
// - Request handling (/ai-gateway/configuration/request-handling/): `cf-aig-max-attempts` sets the attempts (1: no retry).
// - OpenRouter provider (/ai-gateway/usage/providers/openrouter/, read 2026-12-30): `.../openrouter` stands for
//   `https://openrouter.ai/api`, so `/v1/images` is OpenRouter's Images API, the only one that serves every image model we
//   call (https://openrouter.ai/docs/guides/overview/multimodal/image-generation). Its key is a stored one too
//   (/ai-gateway/configuration/bring-your-own-keys/): the gateway adds it "only when the provider authorization header is
//   absent".
// - Timeout (/ai-gateway/configuration/request-handling/): `cf-aig-request-timeout`, in milliseconds.
// - Custom metadata (/ai-gateway/observability/custom-metadata/, read 2026-12-08): `cf-aig-metadata`, a JSON object of
//   string, number or boolean values, at most 10 entries and 12 KB, keys starting `cf.` reserved. Ours names the turn
//   and the request, so a gateway log line joins the turn's trace.
import { SYSTEM_ROUTINE_PROMPTS } from '../routines/prompts.ts'
import { createScriptedModel, routesFor, SCENARIOS, scriptedImage } from '@scripted-model'
import type { MessagesRequest, ScenarioRoute, ScriptedModel } from '@scripted-model'
import type { ImageRoute } from '../model/image-models.ts'

export type ModelPath = '/v1/messages' | '/v1/messages/count_tokens'

/**
 * The ids a call carries to the gateway's log (`cf-aig-metadata`): its turn and the request that sent the turn, or, for
 * a call outside any turn, the job it does and the request it answers.
 */
export type CallMeta = { turnId: string; requestId?: string } | { job: string; requestId: string }

const metadataOf = (m: CallMeta): Record<string, string> => ({ ...('job' in m ? { job: m.job } : { turn_id: m.turnId }), ...(m.requestId !== undefined ? { request_id: m.requestId } : {}) })

/** One call upstream. `headers` are the forwarded Messages API headers; credentials are added here only. */
export type ModelUpstream = (path: ModelPath, init: { body: string; headers: Headers; signal: AbortSignal; meta: CallMeta }) => Promise<Response>

/** The Workers AI binding's gateway method, as much of it as the egress uses. */
export interface AiGatewayBinding {
  gateway(id: string): { getUrl(provider: string): Promise<string> }
}

/** The gateway request for one call (pure, so its exact shape is tested): no provider key, no run token. */
export function gatewayRequest(baseUrl: string, path: ModelPath | '/v1/images', init: { body: string; headers: Headers; signal: AbortSignal; meta: CallMeta }, gatewayToken: string): Request {
  const headers = new Headers(init.headers)
  headers.delete('x-api-key')
  headers.delete('authorization')
  headers.set('cf-aig-authorization', `Bearer ${gatewayToken}`)
  headers.set('cf-aig-collect-log-payload', 'false')
  headers.set('cf-aig-skip-cache', 'true')
  headers.set('cf-aig-max-attempts', '1')
  headers.set('cf-aig-metadata', JSON.stringify(metadataOf(init.meta)))
  return new Request(`${baseUrl.replace(/\/+$/, '')}${path}`, { method: 'POST', headers, body: init.body, signal: init.signal, redirect: 'manual' })
}

/**
 * A failure known to come before the request was sent (the gateway not configured, its URL not found). The model route
 * books such a call at zero; any other rejection may have reached the model, so it's booked at its worst case.
 */
export class PreSendError extends Error {
  override name = 'PreSendError'
}

export interface GatewayEnv { AI?: AiGatewayBinding; AI_GATEWAY_ID?: string; AI_GATEWAY_TOKEN?: string }

/** Whether the deployment has what a call through the gateway needs. */
export const hasGateway = (env: GatewayEnv): env is Required<GatewayEnv> => !!env.AI && !!env.AI_GATEWAY_ID && !!env.AI_GATEWAY_TOKEN

/** The house gateway's address for one provider, and its token. Fails loudly when the deployment lacks its id or token. */
async function gatewayFor(env: GatewayEnv, provider: 'anthropic' | 'openrouter'): Promise<{ base: string; token: string }> {
  if (!hasGateway(env)) throw new PreSendError('the AI Gateway is not configured (AI binding, AI_GATEWAY_ID, AI_GATEWAY_TOKEN)')
  try {
    return { base: await env.AI.gateway(env.AI_GATEWAY_ID).getUrl(provider), token: env.AI_GATEWAY_TOKEN }
  } catch (e) {
    throw new PreSendError(`the AI Gateway URL lookup failed: ${e instanceof Error ? e.name : 'unknown'}`)
  }
}

/** The chat models, through the house gateway. */
export function gatewayUpstream(env: GatewayEnv, fetcher: typeof fetch = fetch): ModelUpstream {
  return async (path, init) => {
    const { base, token } = await gatewayFor(env, 'anthropic')
    return fetcher(gatewayRequest(base, path, init, token))
  }
}

/**
 * One image request upstream (server/model/image-models.ts makes `body`, which names OpenRouter's model, and names its
 * `route`). `timeoutMs`: how long its answer is waited for, by the gateway on its route and here on the direct one.
 */
export type ImageUpstream = (body: Record<string, unknown>, init: { signal: AbortSignal; meta: CallMeta; route: ImageRoute; timeoutMs: number }) => Promise<Response>

/** How long one image request may take, held here and at the gateway, unless its model says otherwise (`requestMs`). */
export const IMAGE_CALL_MS = 60_000

/** OpenRouter's Images API itself, which the gateway's `openrouter/v1/images` stands for. */
const OPENROUTER_IMAGES = 'https://openrouter.ai/api/v1/images'

/** A Workers VPC network binding: a `fetch` that leaves through the account's Cloudflare Gateway, from an address of its own. */
export interface PublicEgressBinding {
  fetch(url: string, init: RequestInit): Promise<Response>
}

export interface DirectEnv { PUBLIC_EGRESS?: PublicEgressBinding; OPENROUTER_MUSE_KEY?: string }

/** Whether the deployment has what the direct route needs: the binding, and a key that isn't blank. */
export const hasDirectRoute = (env: DirectEnv): env is Required<DirectEnv> => !!env.PUBLIC_EGRESS && !!env.OPENROUTER_MUSE_KEY?.trim()

/**
 * The image models, each by its route.
 *
 * `gateway`: the house gateway, as the chat models.
 *
 * `direct`: straight to OpenRouter, over the account's public egress, with the Worker's own key. Muse needs it. OpenRouter
 * refuses Muse ("This model is not available in your region", its step "Gate Meta Image Endpoints with Geo Restrictions")
 * for every request that reaches it as a Worker's subrequest, whatever country it carries: a Worker's own `fetch`, and the
 * gateway's call for us, which is one too. Measured 2026-12-30 with one key, with nobody and with a visitor in Germany
 * behind the Worker: both refused, the same request through this binding answered with a picture. Where the Worker runs
 * changes nothing. A deployment without the binding or the key refuses the model before it sends: it never falls back to
 * the gateway, which would only be refused there.
 * - The binding (developers.cloudflare.com/workers-vpc/configuration/vpc-networks/, read 2026-12-30): `vpc_networks` with
 *   `network_id: "cf1:network"`, whose `fetch` to a public host leaves through Cloudflare Gateway from an egress address,
 *   not Workers' shared one. It needs a Zero Trust organisation with the Gateway proxy on. In beta.
 * - The key goes as `Authorization: Bearer`, as the measured request sent it. It stays in this Worker: the runner asks for
 *   a picture and never holds a key.
 * - The gateway's limits don't apply here: one try (nothing retries), nothing cached, and the call's `timeoutMs` held by
 *   an abort of its own, as the gateway holds it on its route.
 */
export function imageUpstream(env: GatewayEnv & DirectEnv, fetcher: typeof fetch = fetch): ImageUpstream {
  return async (body, { route, timeoutMs, ...init }) => {
    if (route === 'direct') {
      if (!hasDirectRoute(env)) throw new PreSendError('the direct image route is not set up on this account (PUBLIC_EGRESS binding, OPENROUTER_MUSE_KEY)')
      const headers = { authorization: `Bearer ${env.OPENROUTER_MUSE_KEY.trim()}`, 'content-type': 'application/json' }
      return env.PUBLIC_EGRESS.fetch(OPENROUTER_IMAGES, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]), redirect: 'manual' })
    }
    const { base, token } = await gatewayFor(env, 'openrouter')
    const headers = new Headers({ 'content-type': 'application/json', 'cf-aig-request-timeout': String(timeoutMs) })
    return fetcher(gatewayRequest(base, '/v1/images', { body: JSON.stringify(body), headers, ...init }, token))
  }
}

/** The scripted image models (test build only, as `scriptedUpstream`). */
export const scriptedImageUpstream = (): ImageUpstream => async (body, init) => scriptedImage(body, init.signal)

/**
 * The default scenario, and the marker a test names its own with in a user message (`scenario:<name>`). The newest user
 * message that carries one wins, so a resumed session's new prompt plays its own scenario, not the first prompt's.
 */
export const DEFAULT_SCENARIO = 'hello'
/** The test build's routes for turns with no marker (none in any other build: `routesFor` is the off switch's empty one). */
const TEST_ROUTES: readonly ScenarioRoute[] = routesFor(SYSTEM_ROUTINE_PROMPTS)
const SCENARIO_MARKER = /\bscenario:([A-Za-z0-9_-]{1,64})\b/

/**
 * A user message's text: its string content, or its text blocks joined; empty when it carries a tool result (a tool's output is
 * never a prompt: it may quote a marker or a route's text).
 */
const promptTextOf = (m: MessagesRequest['messages'][number]): string => {
  if (m.role !== 'user') return ''
  if (typeof m.content === 'string') return m.content
  if (!Array.isArray(m.content)) return ''
  const blocks = m.content as { type?: unknown; text?: unknown }[]
  if (blocks.some(b => b?.type === 'tool_result')) return ''
  return blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('\n')
}
const markerOf = (m: MessagesRequest['messages'][number]): string | undefined => SCENARIO_MARKER.exec(promptTextOf(m))?.[1]

/**
 * The scenario a request plays and where its conversation starts: the newest user message with a marker (`from`, its
 * index), else (test build routes, P4 W6) the scenario of the first route whose text the first user message contains, from the
 * start, else the default from the start. A route is read from the first user message only (a system routine's turn is its own
 * chat, so its prompt is that message; test build only). A marker always wins over a route. A tool result carries no marker, so a tool loop
 * keeps its prompt's scenario.
 */
export function scenarioStart(request: MessagesRequest, routes: readonly ScenarioRoute[] = TEST_ROUTES): { scenario: string; from: number } {
  for (let i = request.messages.length - 1; i >= 0; i--) {
    const scenario = markerOf(request.messages[i]!)
    if (scenario !== undefined) return { scenario, from: i }
  }
  const first = promptTextOf(request.messages.find(m => m.role === 'user') ?? { role: 'user', content: '' })
  const route = routes.find(r => r.contains !== '' && first.includes(r.contains))
  return { scenario: route?.scenario ?? DEFAULT_SCENARIO, from: 0 }
}

/** The scenario a request plays (`scenarioStart`'s). */
export const scenarioOf = (request: MessagesRequest): string => scenarioStart(request).scenario

let scripted: ScriptedModel | undefined
/** The fixed line the scripted model gives a connection's about draft (route 178). */
const ABOUT_DRAFT_ANSWER = 'Tools and records from the connected app: find them, see what changed and make changes when needed.'

/**
 * The scripted model (test build only; `@scripted-model` is the off switch in every other build). It answers
 * `/v1/messages`; it has no `count_tokens`, so a count gets a 400 and the gate keeps its byte bound (8.2).
 */
export function scriptedUpstream(): ModelUpstream {
  scripted ??= createScriptedModel(SCENARIOS)
  const model = scripted
  return async (path, init) => {
    if (path !== '/v1/messages') {
      return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'the scripted model does not count tokens' } }, { status: 400 })
    }
    let scenario = DEFAULT_SCENARIO
    let body = init.body
    try {
      const request = JSON.parse(init.body) as MessagesRequest
      // A drafted connection about line (route 178) is not a turn and takes no scenario.
      if ('job' in init.meta && init.meta.job === 'about_draft') {
        return Response.json({
          type: 'message', role: 'assistant', model: request.model, stop_reason: 'end_turn', stop_sequence: null,
          content: [{ type: 'text', text: ABOUT_DRAFT_ANSWER }],
          usage: { input_tokens: 10, output_tokens: 5 },
        })
      }
      const at = scenarioStart(request)
      scenario = at.scenario
      // A resumed session's prompt: its turns count from that prompt, not from the session's first one.
      if (at.from > 0) body = JSON.stringify({ ...request, messages: request.messages.slice(at.from) })
    } catch {
      // The scripted model reports the unreadable body itself.
    }
    return model.handle(new Request(`https://scripted.invalid${path}`, { method: 'POST', headers: init.headers, body, signal: init.signal }), scenario)
  }
}
