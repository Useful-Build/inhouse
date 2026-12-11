// The start fields each protocol version may carry: a Worker strips a newer field for an older runner (`startForPeer`),
// so a start that names an older version and carries one isn't speaking the version it named.
import { HELPER_START_KEYS, HELPERS_VERSION, NO_FILES_VERSION, SPEED_VERSION, TITLES_VERSION, TOOL_STAMP_VERSION, TYPED_LINKS_VERSION } from '../../../shared/protocol/index.ts'
import type { RunConfig } from '../protocol/local.ts'

/** Why a start at `protocol` carries a field from a later version (the 400's message); null when it carries none. */
export function newerFieldsRefusal(config: RunConfig, protocol: number): string | null {
  // Below v4 no Worker may send the helper keys.
  const early = HELPER_START_KEYS.filter((k) => config[k] !== undefined)
  if (protocol < HELPERS_VERSION && early.length > 0) return `a v${protocol} start carries ${early.join(', ')}, which come only from v${HELPERS_VERSION}`
  // The typed links: a Worker drops them below v7.
  if (protocol < TYPED_LINKS_VERSION && config.webFetchTyped !== undefined) return `a v${protocol} start carries webFetchTyped, which comes only from v${TYPED_LINKS_VERSION}`
  if (protocol < TITLES_VERSION && config.titleFrom !== undefined) return `a v${protocol} start carries titleFrom, which comes only from v${TITLES_VERSION}`
  const speed = (['auditLate', 'storeDelta', 'keepSession', 'live'] as const).filter((k) => config[k] !== undefined)
  if (protocol < SPEED_VERSION && speed.length > 0) return `a v${protocol} start carries ${speed.join(', ')}, which come only from v${SPEED_VERSION}`
  if (protocol < TOOL_STAMP_VERSION && config.toolStamp !== undefined) return `a v${protocol} start carries toolStamp, which comes only from v${TOOL_STAMP_VERSION}`
  if (protocol < NO_FILES_VERSION && config.noFiles !== undefined) return `a v${protocol} start carries noFiles, which comes only from v${NO_FILES_VERSION}`
  return null
}
