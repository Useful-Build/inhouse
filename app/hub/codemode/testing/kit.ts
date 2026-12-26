// Test kit for code mode in Node (tests only, never imported by hub code): a tool connected by address with its tools
// confirmed, the ready gateway's deps over those connections, and a Shopify-shaped connector.
import { expect } from 'vitest'
import { z } from 'zod'
import { connectors } from '../../connectors/index'
import * as G from '../../connections/gateway'
import { connectionReads } from '../../connections/read'
import type { ConnectionRecord } from '../../connections/record'
import { binding, firstAdmin, server, type ConnWorld } from '../../connections/testing/kit'
import { ok } from '../../index/errors'
import { buildRegistry, type ConnectorModule, type HubConnector, type ReadyGatewayDeps } from '../../registry/registry'
import type { ScriptClient } from '../api'
import type { CodeMode, ScriptTools } from '../types'

export const id = (slug: string) => `mcp:${slug}`
export const recordOf = (w: ConnWorld, slug: string): ConnectionRecord => w.raw(id(slug)) as ConnectionRecord

/** Prepares a connection on `url`, stores its first list, confirms `reads` and `writes`, and trusts it unless told not to. */
export async function connectTools(w: ConnWorld, o: { slug: string; url: string; reads?: string[]; writes?: string[]; trusted?: boolean }): Promise<void> {
  const accountId = id(o.slug)
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: o.slug, binding: binding(o.url) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId })).ok).toBe(true)
  const r = recordOf(w, o.slug)
  const pick = (name: string, mode: 'read' | 'write') => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode })
  const confirmed = await G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId, generation: r.generation, ifRev: r.policyRev,
    tools: [...(o.reads ?? []).map(n => pick(n, 'read')), ...(o.writes ?? []).map(n => pick(n, 'write'))],
  })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  if (o.trusted ?? true) await setTrust(w, o.slug, true)
}

export async function setTrust(w: ConnWorld, slug: string, trusted: boolean): Promise<void> {
  const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: id(slug), trusted, ifRev: recordOf(w, slug).policyRev })
  expect(flipped.ok, JSON.stringify(flipped)).toBe(true)
}

/** The ready gateway's deps over this world's connections, Shopify answered by the given fake. */
export function readyDeps(w: ConnWorld, o: { shopify?: ScriptClient; modules?: readonly HubConnector[]; codemode?: CodeMode } = {}): ReadyGatewayDeps {
  const shopify = o.shopify ?? { graphql: async () => ok({ data: null }) }
  return {
    registry: buildRegistry(o.modules ?? (connectors as readonly HubConnector[])),
    isConfigured: () => true,
    shopifyFor: () => shopify,
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true }),
    connections: connectionReads(w.deps(), undefined),
    ...(o.codemode ? { codemode: o.codemode } : {}),
  }
}

/** A `tools` backend for a script that must not reach it. */
export const noTools: ScriptTools = { name: () => null, call: async () => { throw new Error('reached') } }

/** A Shopify-shaped connector whose one tool reads a GraphQL answer of `size` characters and returns only its length. */
export const shopifyLike: ConnectorModule = {
  id: 'shopify',
  accountId: 'shopify:store',
  scopes: { read: ['read_orders', 'read_returns'], required: ['read_returns'] },
  tools: [{
    name: 'orders_count',
    description: 'Counts.',
    mode: 'read',
    input: z.strictObject({ size: z.number().int().min(0) }),
    async run(ctx, { size }: { size: number }) {
      const r = await ctx.shopify.graphql('{ orders { id } }', { size })
      return r.ok ? ok({ n: String(r.value.data).length }) : r
    },
  }],
}
