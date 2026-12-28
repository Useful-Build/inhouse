// The kinds of tool the Connectors list files its cards under, with no imports: the contract, the catalog and the page
// all read it, and the catalog's nightly check loads it as it is.

/** In the list's order. */
export const TOOL_CATEGORIES = ['store', 'money', 'customers', 'marketing', 'team'] as const
export type ToolCategory = (typeof TOOL_CATEGORIES)[number]

export const CATEGORY_TITLE: Readonly<Record<ToolCategory, string>> = {
  store: 'Store and shipping', money: 'Money', customers: 'Customers', marketing: 'Marketing', team: 'Team and files',
}

/** Where a tool nobody filed goes: one added by its address, whose category isn't known. */
export const OTHER_CATEGORY: ToolCategory = 'team'
