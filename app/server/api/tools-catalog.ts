// The Tools page's catalog: what each built-in connector the hub hosts is called and what it does, keyed by connector
// id. Copy only, no brand data. `listTools` (tools.ts) never invents a tool: a connector listed here shows only when the
// hub returns its account and says it's configured. Slack isn't here since open-tools T3b: it is a connection by address
// (its own entry on the page, by its account id), and the hub names it as the brand's Slack (tools.ts lists its channel).
import type { StageIndex } from '../../shared/contract/common.ts'
import type { ToolCategory } from '../../shared/tool-category.ts'

export interface CatalogEntry {
  /** The connector id: the key the client speaks (`connectTool('slack')`, `/tools/slack`). */
  key: string
  /** The hub's account id for it (the client never builds one). */
  accountId: string
  name: string
  desc: string
  /** Where the Connectors list files it. */
  category: ToolCategory
  site: string
  /** The stage the tool starts at. */
  need: StageIndex
  ex: string[]
  read: string
  draft: string
  run: string
  conn: string
}

/** In display order. */
export const TOOL_CATALOG: readonly CatalogEntry[] = [
  {
    key: 'shopify', accountId: 'shopify:store', name: 'Shopify', desc: 'Orders, products, inventory, refunds and returns', category: 'store', site: 'shopify.com', need: 0,
    ex: ['Which products will run out in the next two weeks?', 'Show me orders stuck over 3 days.', "What were last week's best sellers?"],
    read: 'Orders, products, inventory, refunds and returns',
    draft: 'Tag orders, create draft orders, adjust stock and refund orders, each needing approval',
    run: 'Tag orders, create draft orders and add stock with Always allow, within the limits set in Connectors > Shopify > Permissions',
    conn: 'Custom app on your Shopify store',
  },
]

const byAccount = new Map(TOOL_CATALOG.map(e => [e.accountId, e] as const))

export const catalogByAccount = (accountId: string): CatalogEntry | undefined => byAccount.get(accountId)
