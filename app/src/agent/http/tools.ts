// The Tools page over HTTP: route C reads the tools, D pauses or resumes one, E disconnects a
// connection. Every call takes the hub's account id (`shopify:store`, `mcp:<slug>`) from the Tools data
// (`details[key].accountId`); the client never builds one and never sends a connector key. Plain code, no zod (the entry's size budget, schemas.ts): the transport
// parses each answer with the lazily loaded schemas, and a body is built from them by the caller's `Contract`.
import type { ToolsData } from '../../../shared/contract/tools'
import type { Contract, Transport } from './transport'

const path = (accountId: string, tail: string): string => `/api/tools/${encodeURIComponent(accountId)}/${tail}`

/** Route C. */
export const readTools = (http: Transport): Promise<ToolsData> => http.call({ method: 'GET', path: '/api/tools', schema: 'tools' })

/** Route D: sets the tool's pause (a boolean, so a repeat changes nothing). Answers the state after. */
export const putToolPaused = (http: Transport, k: Contract, accountId: string, paused: boolean): Promise<{ paused: boolean }> =>
  http.call({ method: 'PUT', path: path(accountId, 'paused'), schema: 'toolPaused', json: k.BODIES.toolPaused.parse({ paused }) })

/** Route E. `revoked: false`: the access wasn't revoked at the tool's end, so the team removes the app there too. */
export const postToolDisconnect = (http: Transport, accountId: string): Promise<{ revoked: boolean }> =>
  http.call({ method: 'POST', path: path(accountId, 'disconnect'), schema: 'toolDisconnect', json: {} })
