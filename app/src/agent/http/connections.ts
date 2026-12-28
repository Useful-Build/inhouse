// Connecting a tool by address, over HTTP (routes 160 to 171; 161 prepares, 162 reads, 163 edits, 164 trusts, 167 checks, 171 removes).
// The Admins' Tools screens call these; no zod here (the entry's size budget, schemas.ts): the transport parses each answer
// with the lazily loaded schemas, and a body is built from them. This module loads on the first call, never with Today.
// A credential goes in through `giveConnectionCredential` and never comes back: the route answers 204 with no body.
import type {
  ConfirmToolsInput, ConfirmToolsResult, ConnectionCheckResult, ConnectionCredentialInput, ConnectionDetail, ConnectionSignInStart, ConnectionTool, ConnectionToolsAnswer, ConnectionTrustedInput, ConnectionTrustedResult, DetectAnswer,
  PrepareConnectionInput, UpdateConnectionInput,
} from '../../../shared/contract/connections'
import type { ConnectionToolsView } from '../types'
import type { Transport } from './transport'

const enc = encodeURIComponent
const BASE = '/api/tools/connections'
const at = (id: string, tail = ''): string => `${BASE}/${enc(id)}${tail}`

/** Route 160: asks the address what it needs, with no credential. */
export async function detectAddress(http: Transport, url: string): Promise<DetectAnswer> {
  const k = await http.contract()
  return http.call({ method: 'POST', path: `${BASE}/detect`, schema: 'connectionDetect', json: k.BODIES.connectionDetect.parse({ url }) })
}

/** Route 161: prepares the connection (the hub records it; no credential yet). */
export async function prepareConnection(http: Transport, input: PrepareConnectionInput): Promise<ConnectionDetail> {
  const k = await http.contract()
  return http.call({ method: 'POST', path: BASE, schema: 'connection', json: k.BODIES.connectionPrepare.parse(input) })
}

/** Route 162: the connection as the hub says it stands. */
export const readConnection = (http: Transport, id: string): Promise<ConnectionDetail> =>
  http.call({ method: 'GET', path: at(id), schema: 'connection' })

/** Route 163: its name and what it's for (each left out stays as it is), at the revision read. */
export async function updateConnection(http: Transport, id: string, input: UpdateConnectionInput): Promise<ConnectionDetail> {
  const k = await http.contract()
  return http.call({ method: 'PUT', path: at(id), schema: 'connection', json: k.BODIES.connectionUpdate.parse(input) })
}

/** A little over the 60 seconds the hub gives a whole list (`LIST_BUDGET.ms`, hub/connectors/mcp/sdk.ts), so its answer lands first. */
const CHECK_TIMEOUT_MS = 70_000

/** Route 167: reads the connection's tools from its server now; how many it lists. */
export const checkConnection = (http: Transport, id: string): Promise<ConnectionCheckResult> =>
  http.call({ method: 'POST', path: at(id, '/check'), schema: 'connectionChecked', json: {}, timeoutMs: CHECK_TIMEOUT_MS })

/** Route 178: a model's draft of what it's for, from its tools. Nothing is saved: route 163 saves what the Admin confirms. */
export const draftConnectionAbout = async (http: Transport, id: string): Promise<string> =>
  (await http.call({ method: 'POST', path: at(id, '/about/draft'), schema: 'connectionAboutDraft', json: {} })).about

/** Route 165: where the browser goes to sign in. The caller navigates there. */
export const startConnectionSignIn = (http: Transport, id: string): Promise<ConnectionSignInStart> =>
  http.call({ method: 'POST', path: at(id, '/signin/start'), schema: 'connectionSignIn', json: {} })

/** Route 166: a key, or a registered app's id and secret. Write-only: resolves with nothing; the value is never read back. */
export async function giveConnectionCredential(http: Transport, id: string, input: ConnectionCredentialInput): Promise<void> {
  const k = await http.contract()
  await http.call({ method: 'PUT', path: at(id, '/credential'), schema: 'connectionKeySaved', json: k.BODIES.connectionCredential.parse(input) })
}

/** Route 168: the stored tool snapshot, exactly as the model reads it (`view`: as stored at once, or without input schemas). */
export const readConnectionTools = (http: Transport, id: string, view: ConnectionToolsView = {}): Promise<ConnectionToolsAnswer> => {
  const q = [view.stored ? 'stored=1' : null, view.brief ? 'brief=1' : null].filter(x => x !== null).join('&')
  return http.call({ method: 'GET', path: at(id, '/tools') + (q === '' ? '' : `?${q}`), schema: 'connectionTools' })
}

/** Route 168 for one tool, whole, from the stored snapshot; null when the connection no longer holds it. */
export const readConnectionTool = async (http: Transport, id: string, name: string): Promise<ConnectionTool | null> =>
  (await http.call({ method: 'GET', path: `${at(id, '/tools')}?stored=1&tool=${encodeURIComponent(name)}`, schema: 'connectionTools' })).tools.find(t => t.name === name) ?? null

/** Route 169: confirms each tool as a read, a write or off, at the generation and revision the page read. */
export async function confirmConnectionTools(http: Transport, id: string, input: ConfirmToolsInput): Promise<ConfirmToolsResult> {
  const k = await http.contract()
  return http.call({ method: 'PUT', path: at(id, '/tools'), schema: 'connectionConfirmed', json: k.BODIES.connectionConfirm.parse(input) })
}

/** Route 164: trusts the connection with other tools' data, or stops, at the revision read (route 168's `rev`). */
export async function setConnectionTrusted(http: Transport, id: string, input: ConnectionTrustedInput): Promise<ConnectionTrustedResult> {
  const k = await http.contract()
  return http.call({ method: 'PUT', path: at(id, '/trusted'), schema: 'connectionTrusted', json: k.BODIES.connectionTrusted.parse(input) })
}

/** Route 171: removes the connection, whatever its state; a sign-in it holds is revoked where it can be. */
export const removeConnection = (http: Transport, id: string): Promise<{ revoked: boolean }> =>
  http.call({ method: 'DELETE', path: at(id), schema: 'connectionRemoved' })
