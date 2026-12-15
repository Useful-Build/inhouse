import type { CSSProperties, ReactNode } from 'react'
import type { IconName } from '@/components/ui/icon-names'
import { cn } from '@/lib/utils'

// The icon seam, owned by the app: ui-base's update leaves this file alone. Material Symbols draws by ligature, so
// each base name maps to itself. `satisfies` makes the type check fail when a ui-base release adds a name, until it's
// mapped here.
const BASE_ICONS = {
  arrow_downward: 'arrow_downward', check: 'check', chevron_right: 'chevron_right', close: 'close',
  content_copy: 'content_copy', expand_less: 'expand_less', expand_more: 'expand_more',
  progress_activity: 'progress_activity', search: 'search', unfold_more: 'unfold_more',
} satisfies Record<IconName, string>

/**
 * Glyphs we draw ourselves, where Material's shape doesn't sit right with the rest (its `search` has a long handle that
 * outweighs the bell beside it). Each is drawn on Material's 24-unit grid as round-capped strokes, so `strokeOf` gives
 * it the font's own stroke for the same size and weight. scripts/check-icons.mjs reads these names: a drawn name needs
 * no ligature in the font, and one nothing draws fails the check.
 */
export const DRAWN_ICONS: Record<string, ReactNode> = {
  // The side panel's header actions, after Phosphor's Regular set (MIT), redrawn as strokes on this grid: Material's
  // arrow and tray glyphs at weight 300 read thin and stock beside the file's own title. Four open corners for full
  // screen, the same corners turned in to leave it, a tray under a short arrow, and a square cross.
  corners_out: <><path d="M15.75 4.5H19.5V8.25" /><path d="M8.25 19.5H4.5V15.75" /><path d="M19.5 15.75V19.5H15.75" /><path d="M4.5 8.25V4.5H8.25" /></>,
  corners_in: <><path d="M15 4.5V9H19.5" /><path d="M4.5 15H9V19.5" /><path d="M15 19.5V15H19.5" /><path d="M9 4.5V9H4.5" /></>,
  download_tray: <><path d="M3.75 13.5V19.5H20.25V13.5" /><path d="M12 3V13.5" /><path d="M8.25 9.75 12 13.5 15.75 9.75" /></>,
  close_x: <><path d="M5.25 5.25 18.75 18.75" /><path d="M18.75 5.25 5.25 18.75" /></>,
  // A rounder lens and a short handle: the circle's centre line has radius 6.5 (Material's is about 5.4) and the
  // handle runs 4.15 units out from the circle's edge at 45 degrees. The whole glyph spans 3.25 to 20, as Material's does.
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.1 15.1 19.25 19.25" /></>,
  // A working helper's mark (the chat's helper rows): one four-point spark, filled, its points on the grid's axes. A shape,
  // not a stroke, so it ignores the stroke width; it spans 1.8 to 22.2 so it reads at Material's size at 16px.
  spark: <path fill="currentColor" stroke="none" d="M12 1.8c.6 5.55 4.65 9.6 10.2 10.2-5.55.6-9.6 4.65-10.2 10.2-.6-5.55-4.65-9.6-10.2-10.2 5.55-.6 9.6-4.65 10.2-10.2Z" />,
  // The mark inside Today's ring when the check stopped or is paused (the font subset has no priority_high), from the board.
  priority_high: <path d="M12 6.5v7M12 17.5h.01" />,
  // Today's load error: a cloud struck through (the font subset has no cloud_off), from the approved board's glyph.
  cloud_off: <><path d="M3 3 21 21" /><path d="M8.5 8.6A6 6 0 0 0 6 13.5a4.5 4.5 0 0 0 4.5 4.5H17" /><path d="M12.8 6.1A6 6 0 0 1 18 11.5a3.6 3.6 0 0 1 2.4 5.6" /></>,
  // The composer's + and Dictate, beside its solid Send: Material's `add` and `mic` read faint and spindly there at
  // their small sizes. An even cross, and a capsule in its cradle on a short stem, centred on the grid.
  composer_plus: <path d="M12 5.5v13M5.5 12h13" />,
  composer_mic: <><rect x="9" y="3.25" width="6" height="11" rx="3" /><path d="M5.75 11.25a6.25 6.25 0 0 0 12.5 0" /><path d="M12 17.5v3.25" /></>,
}

/**
 * The stroke Material Symbols Rounded draws at FILL 0, in 24-unit grid units, so a drawn glyph matches the font's.
 * The browser sets the font's optical size to its pixel size (`font-optical-sizing: auto`, clamped to 20..48). Read
 * from the font's outlines (960 units per em) at weight 300: 52 at opsz 20, 60 at 24 and 46 at 48; each 100 of weight
 * adds 20. The font also draws a glyph smaller at opsz 20 (its `search` spans 93% of what it spans at 24), so `scaleOf`
 * gives that too.
 */
function strokeOf(size: number, weight: number) {
  const o = Math.min(48, Math.max(20, size))
  const units = (o <= 24 ? 52 + (o - 20) * 2 : 60 - (o - 24) * (14 / 24)) + (weight - 300) * 0.2
  return units / 40
}
function scaleOf(size: number) {
  const o = Math.min(24, Math.max(20, size))
  return 0.93 + (o - 20) * 0.0175
}

/**
 * Material Symbols Rounded, the app's one icon set, plus the few glyphs in `DRAWN_ICONS`. Weight 300 by default; 400
 * for status glyphs and 14 px or smaller. `name` stays a string: screens use many Material names beyond the base's seven.
 */
export function Icon({ name, size = 20, weight, fill, style, className }: {
  name: string; size?: number; weight?: number; fill?: boolean; style?: CSSProperties; className?: string
}) {
  const w = weight ?? (size <= 14 ? 400 : 300)
  const drawn = DRAWN_ICONS[name]
  if (drawn) {
    const k = scaleOf(size)
    return (
      <svg aria-hidden="true" data-icon={name} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"
        strokeWidth={strokeOf(size, w) / k} className={cn('flex-none', className)} style={style}>
        <g transform={`translate(12 12) scale(${k}) translate(-12 -12)`}>{drawn}</g>
      </svg>
    )
  }
  return (
    <span aria-hidden="true" className={cn('ms', className)}
      style={{ fontSize: size, width: size, fontVariationSettings: `'wght' ${w},'FILL' ${fill ? 1 : 0}`, ...style }}>
      {(BASE_ICONS as Record<string, string>)[name] ?? name}
    </span>
  )
}
