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
  // arrow and tray glyphs at weight 300 read thin and stock beside the file's own title. Two arrows out to opposite
  // corners for full screen, the same two turned in to leave it, a tray under a short arrow, and a square cross.
  arrows_out: <><path d="M14.25 4.5H19.5V9.75" /><path d="M19.5 4.5 13.5 10.5" /><path d="M9.75 19.5H4.5V14.25" /><path d="M4.5 19.5 10.5 13.5" /></>,
  arrows_in: <><path d="M13.5 5.25V10.5H18.75" /><path d="M19.5 4.5 13.5 10.5" /><path d="M10.5 18.75V13.5H5.25" /><path d="M4.5 19.5 10.5 13.5" /></>,
  download_tray: <><path d="M3.75 13.5V19.5H20.25V13.5" /><path d="M12 3V13.5" /><path d="M8.25 9.75 12 13.5 15.75 9.75" /></>,
  close_x: <><path d="M5.25 5.25 18.75 18.75" /><path d="M18.75 5.25 5.25 18.75" /></>,
  // A rounder lens and a short handle: the circle's centre line has radius 6.5 (Material's is about 5.4) and the
  // handle runs 4.15 units out from the circle's edge at 45 degrees. The whole glyph spans 3.25 to 20, as Material's does.
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.1 15.1 19.25 19.25" /></>,
  // The sidebar's collapse and expand button: a window with its left pane, one glyph for both ways (the tooltip says which).
  // Material's own pair packs an arrow into the pane, which clogs at this size. Its lines land on whole pixels at 20px.
  side_panel: <><rect x="3.6" y="4.9" width="16.8" height="14.2" rx="2.75" /><path d="M8.8 4.9V19.1" /></>,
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
  // The media viewer's Zoom out: that cross without its upright, so the two read as a pair (the font subset has no remove).
  minus: <path d="M5.5 12h13" />,
  composer_mic: <><rect x="9" y="3.25" width="6" height="11" rx="3" /><path d="M5.75 11.25a6.25 6.25 0 0 0 12.5 0" /><path d="M12 17.5v3.25" /></>,
  // New Task's card fan, from its approved board: the label row's sparkle and Shuffle, a card's grip and its arrow (up
  // fills the composer, right opens Tools), the routine's clock, and each topic card's tile. Stroked line drawings,
  // except the grip's six dots, a shape. Named `pick_*` so none takes over a Material name another screen draws.
  pick_sparkle: <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />,
  pick_shuffle: <path d="M4 7h3.5c4 0 5 10 9 10H20M17 14l3 3-3 3M4 17h3.5c1.4 0 2.4-1.2 3.3-2.8M13.2 9.8C14.1 8.2 15.1 7 16.5 7H20M17 4l3 3-3 3" />,
  pick_up: <path d="M12 19V5M6 11l6-6 6 6" />,
  pick_right: <path d="M5 12h14M13 6l6 6-6 6" />,
  pick_repeat: <path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4M12 8v4l2.5 2" />,
  pick_list: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  pick_user: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />,
  pick_pen: <path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4" />,
  pick_trend: <path d="M3 17l5-5 4 4 8-8M15 8h5v5" />,
  pick_box: <path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10" />,
  pick_truck: <path d="M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />,
  pick_return: <path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />,
  pick_people: <path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c1-3.5 3.8-5 7-5s6 1.5 7 5M16 3.5a4 4 0 0 1 0 7.5M18 16c2 .6 3.4 2.3 4 5" />,
  // New Task's paused notice, from the board: two filled bars (Material's `pause` is thinner beside the fan's marks).
  pause_bars: <g fill="currentColor" stroke="none"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></g>,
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
