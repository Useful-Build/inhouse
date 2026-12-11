// Where a brand's Durable Objects live. An object is placed where it is first asked for and never moves, so without a
// hint a brand's objects scatter to wherever their first callers ran, and every call between them crosses that gap.
// Each brand's D1 primary and the model API are in eastern North America, so every object of the brand (the product
// Worker's and the hub's) starts there. The hint counts only on an object's first reach; existing objects stay put.
// Every reach of a Durable Object in server/, hub/ and ops/ goes through `homeObject` (build-support/home-region-reach.test.ts).
// https://developers.cloudflare.com/durable-objects/reference/data-location/ (read 2026-12-11)

export const HOME_REGION = 'enam'

/** The one shape `homeObject` needs of a Durable Object namespace (structural, so the browser build can typecheck it). */
interface Namespace<Stub> {
  getByName(name: string, options: { locationHint: typeof HOME_REGION }): Stub
}

/** The named object's stub, created in the brand's home region if this is its first reach. */
export const homeObject = <Stub>(namespace: Namespace<Stub>, name: string): Stub => namespace.getByName(name, { locationHint: HOME_REGION })
