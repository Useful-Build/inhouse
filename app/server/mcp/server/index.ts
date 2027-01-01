// The `inhouse` MCP server: stateless MCP over Streamable HTTP, POST with a JSON
// answer only. Hand-written and small (CHOICE in the design): `initialize` with version negotiation, `ping`,
// `tools/list` and `tools/call`; a notification or a client response is 202 with no body; GET, DELETE and anything else
// is 405 (no SSE stream, no sessions). The egress calls it with the run token's grant, so every call acts as the run's
// person and nobody else. Spec: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports and
// .../basic/lifecycle (version negotiation), .../server/tools (results, `isError`), read 2026-11-20.
import type { KeyedBucket } from '../../db/r2-keys.ts'
import { safeError } from '../../safe-error.ts'
import { z } from 'zod'
import { readCapped } from '../../db/handler-kit.ts'
import { StoreUnavailableError } from '../../db/sql.ts'
import { inputFields } from '../input-fields.ts'
import { ALWAYS_LOAD_META_KEY, INHOUSE_TOOLS, makeImageWords } from '../registry.ts'
import { makeImageInput } from '../tools/images/index.ts'
import { NO_IMAGE_CHOICES, type ImageChoices } from '../../../shared/image-models.ts'
import type { LiveList } from '../../../shared/contract/keys.ts'
import type { FilesMarked } from '../../../shared/contract/runs.ts'
import { readCustomerDetails } from '../../db/customer-reads.ts'
import { TOOL_HANDLERS } from '../tools/index.ts'
import { AFTER_CUSTOMER_DETAILS, CUSTOMER_DETAILS_STAY_TEXT, markedFilesOf, ownPartsOf, refusal, resultSource, WHERE_OTHERS_READ } from './tool.ts'
import type { InhouseToolName, OwnPart } from './tool.ts'
import type { ToolDeps, ToolResult, ToolScope } from './tool.ts'
import type { ApprovalsWiring } from '../tools/approvals/index.ts'
import type { NotifyDeps } from '../tools/notifications/deps.ts'
import { markOutcome, withSpan } from '../../trace/span.ts'

/** The protocol versions this server speaks, newest first; an `initialize` asking for another gets the newest. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const

/** The run's ids, from the run token's grant (the egress); never from the request. */
export interface McpScope {
  memberId: string
  chatId: string
  runId: string
  turnId: string
  /** The connections the person switched off for the run's message (the grant's). Absent: none. */
  connectionsOff?: readonly string[]
  /** The turn's request id (the grant's), on the tools' rows and audit lines. Absent: a fresh one per call. */
  requestId?: string
  /** The turn is the person's own message in their chat, no job's step (the grant's). Absent: anything else. */
  personAsking?: true
  /** Others read this chat (slack/shared.ts, asked at each call by the egress). */
  othersRead?: true
}

export interface McpDeps {
  db: D1Database
  // Passed on to the tools as it is (opaque; built by `notifyDeps(env)`).
  notify?: NotifyDeps
  // approval_request's wiring, passed on as it is (egress/actions.ts `approvalsWiring`).
  approvals?: ApprovalsWiring
  /** The files bucket, passed on to the Library tools as it is. */
  bucket?: KeyedBucket
  /** A routine the agent made or changed, passed on to the routine tools as it is. */
  routineCard?: ToolDeps['routineCard']
  /** A team rule the agent proposed, passed on to the memory tools as it is. */
  ruleCard?: ToolDeps['ruleCard']
  /** check_back's hop to the BrandAgent, passed on to the tool as it is. */
  checkBack?: ToolDeps['checkBack']
  /** Whether a question's answer may still act, passed on to the question and Library tools as it is. */
  answerStands?: ToolDeps['answerStands']
  /** The store check's tools setting, passed on to the routine tools as it is. */
  checkOff?: ToolDeps['checkOff']
  /** The image models, passed on to the image tools as they are. */
  images?: ToolDeps['images']
  /**
   * The sockets' live notice (BrandAgent `listsChanged`): a tool's declared `changes` after a call that succeeded, the
   * person lists to the run's person only, with the Library files it deleted. Absent: no notice (unit tests, the test build's fakes hook).
   */
  changed?: (lists: readonly LiveList[], scope: McpScope, files?: FilesMarked) => Promise<void>
  /** Epoch ms; the real clock by default (tests pass their own). */
  now?: () => number
}

const responseSources = new WeakMap<Response, string>()
/** The connection whose own answer a response carries, if any (tool.ts `fromConnection`): the egress captures its tokens as that connection's. */
export const mcpCaptureSource = (res: Response): string | undefined => responseSources.get(res)
const responseParts = new WeakMap<Response, readonly OwnPart[]>()
/** The same for a response that carries several connections' answers (tool.ts `withOwnParts`): each with its own text. */
export const mcpCaptureParts = (res: Response): readonly OwnPart[] => responseParts.get(res) ?? []

const OTHERS_READ_TEXT = "Not in this chat: it's a Slack channel's thread that others read, and this uses what is only this person's. Carry on without it, or tell them to ask in a direct message to Inhouse."

/** The largest body a call may send. */
const MAX_BODY_BYTES = 256 * 1024

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603

type Id = string | number

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const rpcError = (id: Id | null, code: number, message: string, status = 200) => json({ jsonrpc: '2.0', id, error: { code, message } }, status)
const rpcResult = (id: Id, result: unknown) => json({ jsonrpc: '2.0', id, result })

const inputSchemaOf = (tool: { input: z.ZodType }) => z.toJSONSchema(tool.input, { io: 'input' })

/** The brand's image choices for the list. Off or unreadable: as a brand that made none, since the call itself reads them again and refuses. */
async function listedImages(images: McpDeps['images']): Promise<ImageChoices> {
  try {
    const choices = await images?.choices() ?? null
    return choices === null || choices.default === undefined ? NO_IMAGE_CHOICES : choices
  } catch (err) {
    console.error({ event: 'mcp_image_choices_unread', error: safeError(err) })
    return NO_IMAGE_CHOICES
  }
}

/** `tools/list`: the registry's tools in order, each with its input schema, annotations and the always-load mark. `make_image` is as the brand's Admins set it. */
function toolList(images: ImageChoices) {
  return INHOUSE_TOOLS.map(t => ({
    name: t.name,
    description: t.name === 'make_image' ? makeImageWords(images) : t.description,
    inputSchema: inputSchemaOf(t.name === 'make_image' ? { input: makeImageInput(images) } : TOOL_HANDLERS.get(t.name)!),
    annotations: t.annotations,
    ...(t.alwaysLoad ? { _meta: { [ALWAYS_LOAD_META_KEY]: true } } : {}),
  }))
}

/** Each tool's declared live lists (registry.ts `changes`). */
const CHANGES: ReadonlyMap<string, readonly LiveList[]> = new Map(INHOUSE_TOOLS.map(t => [t.name, t.changes]))

const isId = (v: unknown): v is Id => typeof v === 'string' || (typeof v === 'number' && Number.isInteger(v))
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The CLI's id for the model's tool call (`_meta["claudecode/toolUseId"]`), when it is a plausible one. */
export const TOOL_USE_ID_META_KEY = 'claudecode/toolUseId'
function toolUseIdOf(meta: unknown): string | undefined {
  const v = isObject(meta) ? meta[TOOL_USE_ID_META_KEY] : undefined
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(v) ? v : undefined
}

/** The arguments' problems, short, for the agent to fix its call. */
const issues = (e: z.ZodError) => e.issues.slice(0, 5).map(i => `${i.path.length > 0 ? i.path.join('.') : 'arguments'}: ${i.message}`).join('; ')

/** One MCP POST, answered as the run's person. */
export async function handleMcp(request: Request, scope: McpScope, deps: McpDeps): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } })
  // The spec's DNS-rebinding rule: an `Origin` must be valid. Nothing in a container sends one, so any Origin is refused.
  if (request.headers.has('Origin')) return rpcError(null, INVALID_REQUEST, 'Origin not allowed', 403)
  const version = request.headers.get('MCP-Protocol-Version')
  if (version !== null && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)) return rpcError(null, INVALID_REQUEST, 'Unsupported MCP-Protocol-Version', 400)

  const bytes = await readCapped(request, MAX_BODY_BYTES)
  if (bytes === null) return rpcError(null, INVALID_REQUEST, 'Body too large', 400)
  let message: unknown
  try {
    message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return rpcError(null, PARSE_ERROR, 'Parse error', 400)
  }
  if (Array.isArray(message)) return rpcError(null, INVALID_REQUEST, 'Batches are not supported: send one message per POST', 400)
  if (!isObject(message) || message.jsonrpc !== '2.0') return rpcError(null, INVALID_REQUEST, 'Invalid Request', 400)

  const hasId = 'id' in message
  if (typeof message.method === 'string') {
    if (!hasId) return new Response(null, { status: 202 })   // a notification
    if (!isId(message.id)) return rpcError(null, INVALID_REQUEST, 'Invalid Request: id must be a string or an integer', 400)
  } else {
    // A client's response to a server request (this server sends none): accepted, nothing to do.
    if (hasId && ('result' in message || 'error' in message)) return new Response(null, { status: 202 })
    return rpcError(null, INVALID_REQUEST, 'Invalid Request', 400)
  }
  const id = message.id as Id
  const params = message.params
  if (params !== undefined && !isObject(params)) return rpcError(id, INVALID_PARAMS, 'params must be an object')

  switch (message.method) {
    case 'initialize': {
      const asked = params?.protocolVersion
      if (typeof asked !== 'string') return rpcError(id, INVALID_PARAMS, 'initialize needs params.protocolVersion')
      const agreed = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0]
      return rpcResult(id, { protocolVersion: agreed, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'inhouse', version: '1.0.0' } })
    }
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, { tools: toolList(await listedImages(deps.images)) })
    case 'tools/call': {
      const name = params?.name
      const args = params?.arguments ?? {}
      const impl = typeof name === 'string' ? TOOL_HANDLERS.get(name) : undefined
      if (!impl) return rpcError(id, INVALID_PARAMS, `Unknown tool: ${typeof name === 'string' ? name : '(no name)'}`)
      if (scope.othersRead && WHERE_OTHERS_READ[name as InhouseToolName] === 'refused') return rpcResult(id, refusal('others_read_this_chat', OTHERS_READ_TEXT))
      if (AFTER_CUSTOMER_DETAILS[name as InhouseToolName] === 'refused') {
        // Asked at the call, never kept from the turn's start: the read may be one tool call old. When it can't be
        // answered the tool doesn't run.
        let read: boolean
        try {
          read = await readCustomerDetails(deps.db, scope.chatId)
        } catch (err) {
          console.error({ event: 'mcp_tool_failed', tool: name, requestId: scope.requestId ?? null, error: safeError(err) })
          return rpcError(id, INTERNAL_ERROR, 'Internal error')
        }
        if (read) return rpcResult(id, refusal('customer_details', CUSTOMER_DETAILS_STAY_TEXT))
      }
      const parsed = impl.input.safeParse(args)
      // Input errors are tool execution errors (2025-11-25), so the model can read them and correct its call.
      if (!parsed.success) return rpcResult(id, refusal('invalid_arguments', `The arguments don't fit ${name}: ${issues(parsed.error)}. Fix them and call it again. Its input fields: ${JSON.stringify(inputFields(inputSchemaOf(impl)))}`))
      const now = deps.now ?? Date.now
      const toolUseId = toolUseIdOf(params?._meta)
      const call: ToolScope = { ...scope, nowMs: now(), requestId: scope.requestId ?? `mcp-${crypto.randomUUID()}`, ...(toolUseId ? { toolUseId } : {}), signal: request.signal }
      let result: ToolResult
      try {
        // Each tool call in a span: the tool and whether it answered or refused (a refusal the model reads is the tool doing
        // its job; a throw is the error).
        result = await withSpan('inhouse.tool', { 'inhouse.turn_id': scope.turnId, 'inhouse.request_id': call.requestId, 'inhouse.tool': name as string }, async span => {
          const r = await impl.call(parsed.data, call, { db: deps.db, ...(deps.notify ? { notify: deps.notify } : {}), ...(deps.approvals ? { approvals: deps.approvals } : {}), ...(deps.bucket ? { bucket: deps.bucket } : {}), ...(deps.routineCard ? { routineCard: deps.routineCard } : {}), ...(deps.ruleCard ? { ruleCard: deps.ruleCard } : {}), ...(deps.checkBack ? { checkBack: deps.checkBack } : {}), ...(deps.answerStands ? { answerStands: deps.answerStands } : {}), ...(deps.checkOff ? { checkOff: deps.checkOff } : {}), ...(deps.images ? { images: deps.images } : {}) })
          markOutcome(span, r.isError === true ? 'tool_error' : 'ok', false)
          return r
        })
      } catch (err) {
        if (err instanceof StoreUnavailableError) {
          console.error({ event: 'mcp_store_unavailable', tool: name, requestId: call.requestId, error: safeError(err) })
          return rpcResult(id, refusal('unavailable', 'Saved memory and chat history are unavailable for a moment. Try once more; if it fails again, carry on without them and say so.'))
        }
        console.error({ event: 'mcp_tool_failed', tool: name, requestId: call.requestId, error: safeError(err) })
        return rpcError(id, INTERNAL_ERROR, 'Internal error')
      }
      const changes = CHANGES.get(name as string) ?? []
      if (result.isError !== true && changes.length > 0 && deps.changed) {
        // A failed notice is logged, never the call's failure: what the tool did stands, and the tabs catch up on focus.
        try {
          await deps.changed(changes, scope, markedFilesOf(result))
        } catch (err) {
          console.error({ event: 'live_notice_failed', tool: name, error: safeError(err) })
        }
      }
      const res = rpcResult(id, result)
      const source = resultSource(result)
      if (source !== undefined) responseSources.set(res, source)
      responseParts.set(res, ownPartsOf(result))
      return res
    }
    default:
      return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${message.method}`)
  }
}

/** `handleMcp` bound to its deps: the egress's `McpHandler` (wired as `mcpHandler({ db: env.DB })`). */
export const mcpHandler = (deps: McpDeps) => (request: Request, scope: McpScope): Promise<Response> => handleMcp(request, scope, deps)
