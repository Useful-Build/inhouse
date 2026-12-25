// Running live cases through the tools' own `run`, and comparing two runs (the differential). Shared by the recorder's
// step engine and the live script.
import type { HubResult } from '../../../hub/index/contract'
import { err, ok } from '../../../hub/index/errors'
import type { ShopifyReadClient, ToolDef } from '../../../hub/registry/registry'
import { shopifyConnector } from '../../../hub/packs/ecommerce-shopify/route'
import type { LiveCase } from './cases'

export const TOOLS: ReadonlyMap<string, ToolDef<any>> = new Map(shopifyConnector.tools.map(t => [t.name, t]))

const SCOPE = { kind: 'server', job: 'shopify-live', requestId: 'shopify-live' } as const

export function toolFor(c: LiveCase): ToolDef<any> {
  const t = TOOLS.get(c.tool)
  if (!t) throw new Error(`case "${c.name}": unknown tool ${c.tool}`)
  return t
}

/** The input for page `page` (0-based), given the previous page's result. */
export function pageInput(c: LiveCase, previous: unknown): Record<string, unknown> {
  if (previous === undefined) return c.input
  const cursor = (previous as { nextCursor?: unknown }).nextCursor
  if (typeof cursor !== 'string') throw new Error(`case "${c.name}": no cursor for the next page`)
  return { ...c.input, after: cursor }
}

export const hasNext = (result: unknown) => typeof (result as { nextCursor?: unknown } | null)?.nextCursor === 'string'

/** Runs a case through the tool, following nextCursor up to `pages`. */
export async function runCase(c: LiveCase, client: ShopifyReadClient): Promise<HubResult<unknown[]>> {
  const tool = toolFor(c)
  const out: unknown[] = []
  for (let page = 0; page < (c.pages ?? 1); page++) {
    if (page > 0 && !hasNext(out[page - 1])) break
    const input = tool.input.safeParse(pageInput(c, out[page - 1]))
    if (!input.success) return err('invalid_args', c.tool)
    const r = await tool.run({ shopify: client, scope: SCOPE, nowMs: 0 }, input.data)
    if (!r.ok) return r
    out.push(r.value)
  }
  return ok(out)
}

/** The document and variables a tool sends for `input`, captured without sending anything. */
export async function captureRequest(tool: ToolDef<any>, input: unknown): Promise<{ query: string; variables: Record<string, unknown> }> {
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) throw new Error(`invalid input for ${tool.name}`)
  let captured: { query: string; variables: Record<string, unknown> } | null = null
  await tool.run(
    {
      shopify: {
        graphql: async (query, variables) => {
          captured = { query, variables: variables ?? {} }
          return err('internal')
        },
      },
      scope: SCOPE,
      nowMs: 0,
    },
    parsed.data,
  )
  if (!captured) throw new Error(`${tool.name} sent nothing`)
  return captured
}

const GID = /^gid:\/\/shopify\/([A-Za-z]+)\/\d+$/

/**
 * Makes two runs comparable: cursors become whether there is one; gids and location names go through the maps when
 * given (record mode, where the renumbering is known), else down to their type (check mode).
 */
export function normalise(v: unknown, maps?: { ids: ReadonlyMap<string, string>; locations: ReadonlyMap<string, string> }, key = ''): unknown {
  if (Array.isArray(v)) return v.map(x => normalise(x, maps))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = k === 'nextCursor' ? x !== null : normalise(x, maps, k)
    return out
  }
  if (typeof v === 'string') {
    const m = GID.exec(v)
    if (m) return maps ? (maps.ids.get(v) ?? v) : `gid://shopify/${m[1]}/*`
    if (key === 'location') return maps ? (maps.locations.get(v) ?? v) : 'Location *'
  }
  return v
}

/** The first path where two values differ, or null. Says where, never what (values can be store data). */
export function firstDifference(a: unknown, b: unknown, path = '$'): string | null {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`
    for (let i = 0; i < a.length; i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`)
      if (d) return d
    }
    return null
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    for (const k of keys) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`)
      if (d) return d
    }
    return null
  }
  return Object.is(a, b) ? null : `${path}: values differ`
}

type Shape = {
  null: boolean
  scalars: Set<string>
  array?: { items: Shape | null }
  object?: { keys: Record<string, Shape> }
}

const GID_TYPE = /^gid:\/\/shopify\/([A-Za-z]+)\/\d+$/

const emptyShape = (): Shape => ({ null: false, scalars: new Set() })

function addValue(shape: Shape, value: unknown): void {
  if (value === null) {
    shape.null = true
    return
  }
  if (Array.isArray(value)) {
    const array = (shape.array ??= { items: null })
    if (value.length) {
      const items = (array.items ??= emptyShape())
      for (const item of value) addValue(items, item)
    }
    return
  }
  if (typeof value === 'object') {
    const object = (shape.object ??= { keys: {} })
    for (const [k, x] of Object.entries(value as Record<string, unknown>)) addValue((object.keys[k] ??= emptyShape()), x)
    return
  }
  if (typeof value === 'string') {
    const gid = GID_TYPE.exec(value)
    shape.scalars.add(gid ? `gid:${gid[1]}` : 'string')
    return
  }
  shape.scalars.add(typeof value)
}

/** The shape of all result pages together: field names, types (including a gid's resource type), arrays and nulls. */
function shapeOfPages(pages: readonly unknown[]): Shape {
  const shape = emptyShape()
  for (const page of pages) addValue(shape, page)
  return shape
}

function typeName(shape: Shape): string {
  const kinds = [...shape.scalars].sort()
  if (shape.array !== undefined) kinds.push('array')
  if (shape.object !== undefined) kinds.push('object')
  if (!kinds.length) return 'null'
  if (shape.null) kinds.push('null')
  return kinds.join('|')
}

/**
 * Compares two results' shapes, ignoring values, array lengths and element order. A null may stand where the recording
 * has a scalar or object (data-driven nullability); a null result array or a different type, gid resource or field set
 * differs. Says where and what kind, never store data.
 */
function shapesDiffer(live: Shape, recorded: Shape, path: string): string | null {
  const liveData = live.scalars.size > 0 || live.array !== undefined || live.object !== undefined
  const recordedData = recorded.scalars.size > 0 || recorded.array !== undefined || recorded.object !== undefined
  if (!liveData) {
    if (!recordedData) return null
    if (recorded.array !== undefined) return `${path}: null, recording has ${typeName(recorded)}`
    return null
  }
  if (!recordedData) return null
  for (const type of live.scalars) {
    if (!recorded.scalars.has(type)) return `${path}: type ${type}, recording has ${typeName(recorded)}`
  }
  if (live.array !== undefined) {
    if (recorded.array === undefined) return `${path}: type array, recording has ${typeName(recorded)}`
    if (live.array.items && recorded.array.items) {
      const d = shapesDiffer(live.array.items, recorded.array.items, `${path}[]`)
      if (d) return d
    }
  }
  if (live.object !== undefined) {
    if (recorded.object === undefined) return `${path}: type object, recording has ${typeName(recorded)}`
    const keys = live.object.keys
    const recordedKeys = recorded.object.keys
    const missing = Object.keys(recordedKeys)
      .filter(k => !Object.hasOwn(keys, k))
      .sort()
    const extra = Object.keys(keys)
      .filter(k => !Object.hasOwn(recordedKeys, k))
      .sort()
    if (missing.length || extra.length) {
      const parts = [...(missing.length ? [`missing ${missing.join(',')}`] : []), ...(extra.length ? [`unexpected ${extra.join(',')}`] : [])]
      return `${path}: fields differ (${parts.join('; ')})`
    }
    for (const k of Object.keys(recordedKeys).sort()) {
      const d = shapesDiffer(keys[k]!, recordedKeys[k]!, `${path}.${k}`)
      if (d) return d
    }
  }
  return null
}

/** The first shape difference between a live run's pages and the recorded run's pages, or null. */
export function firstShapeDifference(live: readonly unknown[], recorded: readonly unknown[]): string | null {
  return shapesDiffer(shapeOfPages(live), shapeOfPages(recorded), '$')
}
