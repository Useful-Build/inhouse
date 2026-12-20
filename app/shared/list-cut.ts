// Kept outside the hub so the product Worker, which may name a hub file only as a type, can tell these words apart
// from a server's own description and pass them on as ours.
/**
 * A cut tool's description in a list of every connection's tools (`listTools`, `listWriteTools`): its connection didn't
 * fit in the room one answer keeps for them all (connections/list-budget.ts), so the tool is listed by its name and ids
 * with these words and an open schema (`{ type: 'object' }`), never left out. Our words, in place of the server's, so the
 * product lists them unquoted (server/egress/hub.ts, actions.ts).
 */
export const LIST_CUT_DESCRIPTION =
  "Only this tool's name is listed: this brand's connected tools are too large to list in full together, so its description and input schema were left out. Switching off tools or connections that aren't needed makes room."

/**
 * The `_meta` key on a `tools/list` answer the egress marks short: the hub left a connection out of the list for now
 * (it couldn't read it in time). The runner keeps no stamp shortcut on such a list (runner/src/server/kept-tools.ts).
 */
export const PARTIAL_LIST_META = 'inhouse/partial'
