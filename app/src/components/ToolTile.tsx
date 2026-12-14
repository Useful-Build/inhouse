// A tool's small tile in the composer's tools menu, its logo stack and New Task's pick cards.
import { ToolMark } from '../screens/tools/page/ToolMark'
import { iconOf } from '../screens/tools/page/icon-src'
import type { ToolDetail } from '../agent/types'

/**
 * The Tools page's mark (`ToolMark`): a built-in tool's logo by its key; a tool connected by address has no logo file by its
 * key, so the vendor logo its address earned, else its own icon, else its initials, never an image that can't load.
 */
export function ToolTile({ k, detail, round, size = 'sm', className }: { k: string; detail: ToolDetail; round?: boolean; size?: 'sm' | 'pick' | 'stack'; className?: string }) {
  return <ToolMark name={detail.name} logo={detail.connection === undefined ? k : detail.connection.logo} icon={iconOf(detail.connection)} size={size} round={round} className={className} />
}
