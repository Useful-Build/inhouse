// The demo's tools connected by address (Stage 1 M4-U2b, decision D3): what the Admin's page reads for them (routes 162 and 168) on the
// invented data in sample-data/connections.json. The demo shows only what a brand's people see, so there is no Inhouse team view here:
// no detect, no prepare, no confirming of tools, and the Admin's own step (a sign-in, a key) is a refusing stub in mock.ts. It loads with
// the first read of a connection (its module and sample data), outside Today's first load (check-bundle). The list the person sees
// (tools.json details) says the same state; mock.connections.test.ts holds the two equal.
import raw from '@sample/connections.json'
import type { ConnectionDetail, ConnectionToolsAnswer } from './types'
import { AgentError } from './types'
import { NOT_FOUND } from '../../shared/contract/error-codes'
import { demoAt } from './demo-clock'

type RawDetail = Omit<ConnectionDetail, 'list'> & { list: { fetchedAt: string; ttlMs: number; complete: boolean } | null }
type RawTool = ConnectionToolsAnswer['tools'][number]
const connections = raw.connections as unknown as Record<string, { detail: RawDetail; tools: RawTool[] }>

export interface MockConnectionsHost {
  /** Whether the brand's list holds this connection now (the scenario hides them where nothing is connected, or the hub couldn't answer). */
  listed(id: string): boolean
}

export class MockConnections {
  private h: MockConnectionsHost
  constructor(h: MockConnectionsHost) { this.h = h }

  private find(id: string) {
    const c = Object.hasOwn(connections, id) ? connections[id] : undefined
    if (!c || !this.h.listed(id)) throw new AgentError(NOT_FOUND, "That isn't there any more.")
    return c
  }
  private freshness(l: RawDetail['list']): ConnectionDetail['list'] {
    return l === null ? null : { fetchedAt: demoAt(l.fetchedAt), ttlMs: l.ttlMs, complete: l.complete }
  }

  /** Route 162: the connection as the hub says it stands. No credential, ever. */
  read(id: string): ConnectionDetail {
    const { detail } = this.find(id)
    return { ...detail, list: this.freshness(detail.list) }
  }
  /** Route 168: the stored tool snapshot, as the model reads it. A connection never listed has none. */
  tools(id: string): ConnectionToolsAnswer {
    const { detail, tools } = this.find(id)
    return { generation: detail.generation, rev: detail.rev, list: this.freshness(detail.list), tools }
  }
}
