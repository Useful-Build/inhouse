// The start fields each protocol version may carry: a Worker strips a newer field for an older runner (`startForPeer`),
// so a start that names an older version and carries one isn't speaking the version it named.
import { NO_FILES_VERSION, TOOL_STAMP_VERSION } from '../../../shared/protocol/index.ts'
import type { RunConfig } from '../protocol/local.ts'

/** Why a start at `protocol` carries a field from a later version (the 400's message); null when it carries none. */
export function newerFieldsRefusal(config: RunConfig, protocol: number): string | null {
  if (protocol < TOOL_STAMP_VERSION && config.toolStamp !== undefined) return `a v${protocol} start carries toolStamp, which comes only from v${TOOL_STAMP_VERSION}`
  if (protocol < NO_FILES_VERSION && config.noFiles !== undefined) return `a v${protocol} start carries noFiles, which comes only from v${NO_FILES_VERSION}`
  return null
}
