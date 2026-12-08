// Known-server manifests. A manifest names one exact MCP
// endpoint (scheme, host, port, path), never an origin, and carries settings and its review's tool classes only: it
// never adds a destination, a credential or a tool, and its classes only narrow a tool's mode (one it doesn't class
// `read` can't be confirmed a read, connections/snapshot.ts `confirmed`). Its settings hold across detect, the connection
// check, the list and every call. Settings use the binding's own bounds (index/schemas.ts): at most 20, each a lower-case
// name and a value of 200 at most.
import type { ToolClass } from '../../../index/contract'

export type McpManifest = {
  /** The exact endpoint, as a WHATWG URL's `href`. A second endpoint on the same origin is another server. */
  endpoint: string
  /** For example `{ plain_tools: 'yes' }` for a server with its own code mode. */
  settings: Readonly<Record<string, string>>
  /**
   * Each tool the review classed, by the server's own name. A tool it doesn't name is a `write`: Off on connect, and
   * never a read (connections/defaults.ts).
   */
  tools: Readonly<Record<string, ToolClass>>
}
