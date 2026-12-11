// Where a brand's Durable Objects live. An object is placed where it is first asked for and never moves, so without a
// hint a brand's objects scatter to wherever their first callers ran, and every call between them crosses that gap.
// Each brand's D1 primary and the model API are in eastern North America, so every object of the brand (the product
// Worker's and the hub's) starts there. The hint counts only on an object's first reach; existing objects stay put.
// Every reach of a Durable Object in server/, hub/ and ops/ goes through `homeObject` (build-support/home-region-reach.test.ts).
// https://developers.cloudflare.com/durable-objects/reference/data-location/ (read 2026-12-11)

export const HOME_REGION = 'enam'

/** The location hints an object may be made under: the home region, and the far ones the hub's `place` test op uses. */
export const REGIONS = ['wnam', HOME_REGION, 'weur', 'eeur', 'apac', 'oc'] as const
export type Region = (typeof REGIONS)[number]

/** The one shape `homeObject` needs of a Durable Object namespace (structural, so the browser build can typecheck it). */
interface Namespace<Stub> {
  getByName(name: string, options: { locationHint: Region }): Stub
}

/**
 * The named object's stub, created in the brand's home region if this is its first reach. Only the hub's test-control
 * `place` op passes another `region`, to make a connection's object far away on purpose.
 */
export const homeObject = <Stub>(namespace: Namespace<Stub>, name: string, region: Region = HOME_REGION): Stub =>
  namespace.getByName(name, { locationHint: region })
