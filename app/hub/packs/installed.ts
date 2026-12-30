// Registry: the installed packs' hub connectors and code mode's host. Read only by
// connectors/index.ts (the connector list) and codemode/route.ts (the host its two tools share an account with). It
// imports exactly the pack files those two imported before M7-H1, so the module graph gains one hop and no cycle.
import type { ConnectorModule } from '../registry/registry'
import { shopifyConnector } from './ecommerce-shopify/route'

/** The host's optional scope for orders of any age: code_run describes how far back its orders go by it. */
export { ORDER_HISTORY_SCOPE } from './ecommerce-shopify/documents'

/** The packs' connector modules, in the connector list's order (connectors/index.ts puts them first, as before). */
export const PACK_CONNECTORS: readonly ConnectorModule[] = [shopifyConnector]

/**
 * The connector code mode is hosted by (v0 Q4 = A): code_run and code_describe share its id, account, scopes and API
 * version, so its readiness, pause and configuration are theirs.
 */
export const CODE_MODE_HOST: ConnectorModule = shopifyConnector

if (!PACK_CONNECTORS.includes(CODE_MODE_HOST)) throw new Error('hub packs: code mode\'s host is not an installed connector')
