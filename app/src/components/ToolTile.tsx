// A tool's small tile in the composer's tools menu and its logo stack.
import { LogoTile } from '../ui'
import { ToolMark } from '../screens/tools/page/ToolMark'
import type { ToolDetail } from '../agent/types'

/**
 * A built-in tool's logo by its key. A tool connected by address has no logo file by its key, so its mark is the Tools
 * page's (`ToolMark`): the vendor logo its address earned, else its initials, never an image that can't load.
 */
export function ToolTile({ k, detail, round, className }: { k: string; detail: ToolDetail; round?: boolean; className?: string }) {
  if (detail.connection !== undefined) return <ToolMark name={detail.name} logo={detail.connection.logo} size="sm" round={round} className={className} />
  return <LogoTile k={k} size="sm" round={round} className={className} />
}
