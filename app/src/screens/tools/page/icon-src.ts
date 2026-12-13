// Where a connected tool's own icon loads from: the client entry decides (the product's icon route, or the demo's own
// picture), by the connection's id and the icon's hash.
import { connectionIconSrc } from '../../../agent'

/** Where a connection's own icon loads from, or undefined when it has none. */
export const iconOf = (c: { id: string; icon?: string | undefined } | undefined): string | undefined =>
  c?.icon === undefined ? undefined : connectionIconSrc(c.id, c.icon)
