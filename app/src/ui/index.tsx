// Shared UI primitives, built on the shadcn components in src/components/ui. Screens use these plus token classes.
// Inline styles here are only for values that come in as props (sizes, a caller's color).
import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { cn } from '@/lib/utils'
import { Avatar as UiAvatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button as UiButton } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Switch as UiSwitch, switchRootClass, switchThumbClass } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'
import { agent } from '../agent'
import { pickPhoto } from './photo'
import { avatarName, initials, memberFor, photoOf, userName } from '../state/derive'
import { useAgentData, useAgentState, useUi } from '../state/store'
import { Icon as BaseIcon } from '@/components/ui/icon'
import { ICON_NAMES, type IconName } from './icon-manifest'
import { logoSrc } from '../../shared/logo-keys'
import { NO_MOTION } from './motion'
import { TAP, TAP_Y } from './fields'
import { claimTrigger, keepForToast, rememberTrigger, restoreFocus } from './dialogs'

export type { IconName }

const KNOWN_ICONS: ReadonlySet<string> = new Set(ICON_NAMES)
const warned = new Set<string>()
/**
 * The app's Icon. The font holds only the names in `icon-manifest.ts`, so a name that isn't there (one from data, or
 * a new one nobody added to the manifest) would draw as ligature text: it draws a neutral dot instead, and warns in dev.
 * Literal names in code are checked by `lint:tokens` (scripts/check-icons.mjs).
 */
export function Icon({ name, ...rest }: Omit<ComponentProps<typeof BaseIcon>, 'name'> & { name: IconName | (string & {}) }) {
  const known = KNOWN_ICONS.has(name)
  if (!known && import.meta.env.DEV && !warned.has(name)) { warned.add(name); console.warn(`Icon "${name}" is not in src/ui/icon-manifest.ts: drawing the fallback.`) }
  return <BaseIcon name={known ? name : 'circle'} {...rest} />
}

type BtnVariant = 'primary' | 'secondary' | 'outline' | 'surface' | 'inverse' | 'toast' | 'soft' | 'ghost' | 'link' | 'quiet' | 'destructive'
// `null` is an app-only look: the ui-base Button adds no variant classes, and APP_BTN supplies them.
const BTN_VARIANT = {
  primary: 'default', secondary: 'secondary', outline: 'outline', surface: null, inverse: null, toast: null, soft: 'soft', ghost: 'ghost', link: 'link', quiet: null, destructive: null,
} as const
const APP_BTN: Partial<Record<BtnVariant, string>> = {
  // A card-coloured button with no border, for a tinted or dark strip (a banner, the status pill).
  surface: 'bg-card text-foreground hover:bg-accent',
  // On a selection bar: a faint light fill. Disabled, the text fades (the button never dims as a whole).
  inverse: 'bg-primary-foreground/15 text-primary-foreground hover:bg-primary-foreground/25 disabled:text-primary-foreground/55',
  // The toast's Undo: the inverse fill, round so it sits inside the pill (its 6px inset keeps the corners concentric).
  toast: 'rounded-full bg-primary-foreground/15 text-primary-foreground hover:bg-primary-foreground/25',
  // The app's own red, so the text on it reads in dark too (--app-destructive-solid and --app-on-destructive).
  destructive: 'bg-destructive-solid text-on-destructive hover:bg-destructive-solid/90',
  // A back link or other quiet text link. A link is text: no box.
  quiet: 'font-normal text-foreground-3 hover:underline h-auto px-0',
}
// Sizes that set their own radius in ui-base's Button: a quiet link keeps the size's corners there, as it always did.
const SIZE_HAS_RADIUS = new Set<string | undefined>(['xs', 'lg', 'icon-sm'])
// Only a disabled primary button dims: this cancels ui-base's disabled:opacity-50 on every other look.
const NO_DISABLED_FADE = 'disabled:opacity-100'

/**
 * A button. Sizes: `sm` 28px (a small action in a row), `default` 32px (actions on a card or in a list row), `lg` 38px (a page or
 * window's main actions, next to fields), `xs` 22px pill (Pause and Resume in the status pill), `icon-sm` 28px square.
 * Pick a size; don't set a height, radius or padding on the call. `surface` is a borderless card-coloured button for a
 * tinted strip; `inverse` is for a selection bar, `toast` the toast's Undo, `quiet` for a back link.
 */
export function Button({ variant = 'primary', size, className, type = 'button', ...rest }: ComponentProps<'button'> & {
  variant?: BtnVariant; size?: 'default' | 'sm' | 'lg' | 'xs' | 'icon-sm'
}) {
  return <UiButton type={type} variant={BTN_VARIANT[variant]} size={size}
    className={cn(APP_BTN[variant], variant === 'quiet' && !SIZE_HAS_RADIUS.has(size) && 'rounded-xs', variant !== 'primary' && NO_DISABLED_FADE, className)} {...rest} />
}

// The app's frame (top bar, sidebar header): a faint fill on hover and while its pop-up is open.
const CHROME = 'flex-none text-foreground-3 hover:bg-foreground/5 hover:text-foreground-2 data-[state=open]:bg-foreground/5'
// The small actions under a message (Copy, Reply, Rate...): a tighter corner and a stronger fill on hover and while open.
const ACTION = 'rounded-md hover:bg-fill-hover aria-expanded:bg-fill-hover'
// A card's own menu button: a circular resting border and fill so it reads as a button, a stronger fill on hover and while open.
const CARD = 'rounded-full border border-border bg-card shadow-xs hover:bg-fill-hover aria-expanded:bg-fill-hover'
// On the ink toast: light glyph, round like the pill, a faint light fill on hover (the toast Button's fill).
const INVERSE = 'rounded-full text-primary-foreground/70 hover:bg-primary-foreground/15 hover:text-primary-foreground'

/**
 * An icon-only button. `label` is its accessible name and its tooltip. `size` is the glyph's size in px; `box` is the button's own size step (`icon` 32px, `icon-sm` 28px, `icon-lg`).
 * `shortcut` (from `SHORTCUTS` in `src/shell/nav.ts`) shows after the label in the tooltip and sets `aria-keyshortcuts`.
 */
export function IconButton({ icon, label, tip = label, tipSide, size = 20, box = 'icon', variant = 'ghost', filled, shortcut, className, ...rest }: ComponentProps<'button'> & {
  icon: string; label: string; size?: number; box?: 'icon' | 'icon-sm' | 'icon-lg'; shortcut?: { label: string; aria: string }
  /** The tooltip's text when it says more or less than the name (the action a toggle will do, a short word for a long
   * name). `false` for no tooltip: a glyph that says it all (Close, Dismiss, a "..." menu), where a label would only cover the page. */
  tip?: string | false
  /** `chrome` for the app's frame: the top bar and the sidebar header. `action` for the small actions under a message (with `box="icon-sm"`). `card` for a card's own menu button. `inverse` on the dark toast. */
  variant?: 'ghost' | 'chrome' | 'action' | 'card' | 'inverse'
  /** The filled glyph (a picked rating). */
  filled?: boolean
  /** Where the tooltip opens (`right` in the collapsed sidebar). */
  tipSide?: 'top' | 'right' | 'bottom' | 'left'
}) {
  // A message's 28px actions keep their look on a phone, each with a 44px-tall tap area as wide as the button, so
  // neighbours' areas don't overlap.
  const phone = useUi(s => s.phone)
  const button = (
    <UiButton type="button" variant={variant === 'chrome' || variant === 'inverse' ? null : 'ghost'} size={box} aria-label={label} aria-keyshortcuts={shortcut?.aria}
      className={cn(variant === 'chrome' && CHROME, variant === 'action' && ACTION, variant === 'card' && CARD, variant === 'inverse' && INVERSE, variant === 'action' && phone && TAP_Y, NO_DISABLED_FADE, className)} {...rest}>
      <Icon name={icon} size={size} fill={filled} />
    </UiButton>
  )
  if (tip === false) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side={tipSide}>{tip}{shortcut && <kbd className="ml-1.5 font-sans text-primary-foreground/70">{shortcut.label}</kbd>}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A person's round avatar: their photo, else initials. `who` is a member id, a name or a label that starts with
 * one ("Dana approved"). The signed-in user's name follows the Name setting.
 */
/**
 * `cssInitials`: the initials are drawn by CSS (`data-initials`), not as text, for an avatar inside a control whose name
 * is an `aria-label` (the sidebar's account row): axe's label-content-name-mismatch counts aria-hidden text that is on
 * screen, and "SM" isn't in "Sam Mercer, account and settings". It looks the same.
 */
export function Avatar({ who, size = 24, fontSize = Math.round(size * 0.42), cssInitials = false }: { who: string; size?: number; fontSize?: number; cssInitials?: boolean }) {
  const data = useAgentData()
  const st = useAgentState()
  const me = userName({ agent: st, data })
  const m = memberFor(data, who, me)
  // The members list may not be read yet, so the signed-in person's own photo also comes from `me()`.
  const photo = pickPhoto(m ? photoOf(data, m.id) : null, !!m && m.id === data.meta.currentUser.id, agent.me()?.photoUrl)
  const name = avatarName(data, who, me)
  return (
    <UiAvatar aria-hidden="true" className={cn(photo && 'after:absolute after:inset-0 after:rounded-full after:inset-ring after:inset-ring-input')}
      style={{ width: size, height: size, fontSize }}>
      {photo && <AvatarImage src={photo} alt="" width={size} height={size} draggable={false} className="block" />}
      {/* While a photo loads this is the plain grey circle; without one, the initials. */}
      {cssInitials
        ? <AvatarFallback className="text-parent initials-css" data-initials={photo ? undefined : initials(name)} />
        : <AvatarFallback className="text-parent">{photo ? null : initials(name)}</AvatarFallback>}
    </UiAvatar>
  )
}

// An off switch's track is its own token (dark needs a lighter one), and a switch that can't change never dims:
// it keeps its look, and a locked one says why in a tooltip (on a tap too) and to screen readers.
const SWITCH = 'data-[state=unchecked]:bg-switch-off disabled:opacity-100'

/**
 * On/off switch. `small` is the 32x20 version used in menus. Without `onChange` it shows disabled.
 * `reason` is a switch that can't be changed and says why: it stays focusable, the reason is its description for
 * screen readers, and it shows in a tooltip on hover, keyboard focus and a click or tap (touch has no hover).
 */
export function Switch({ on, onChange, label, small, disabled, reason }: { on: boolean; onChange?: () => void; label: string; small?: boolean; disabled?: boolean; reason?: string }) {
  // A 44px tap area on a phone, around the small switch.
  const phone = useUi(s => s.phone)
  const reasonId = useId()
  const [tip, setTip] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // A tap anywhere outside the switch closes a tap-opened reason, another switch included (each one stops its click).
  useEffect(() => {
    if (!tip) return
    const close = (e: PointerEvent) => { if (!trigger.current?.contains(e.target as Node)) setTip(false) }
    document.addEventListener('pointerdown', close, true)
    return () => document.removeEventListener('pointerdown', close, true)
  }, [tip])
  const sw = (
    <UiSwitch checked={on} onCheckedChange={() => { if (!reason) onChange?.() }} aria-label={label} size={small ? 'sm' : 'default'} disabled={!reason && (disabled || !onChange)}
      // Described by the hidden reason while the tooltip is closed; while it's open the tooltip describes it, so the
      // reason is heard once.
      aria-disabled={reason ? true : undefined} aria-describedby={reason && !tip ? reasonId : undefined}
      // The tooltip trigger passes its own data-state (closed, delayed-open), which would win over the switch's: state it
      // here. Only then: Radix spreads props after its own data-state, so even `data-state={undefined}` erases it and
      // the track loses its checked and unchecked fills.
      {...(reason ? { 'data-state': on ? 'checked' : 'unchecked' } : {})}
      className={cn(SWITCH, reason && 'cursor-default', phone && TAP)} onClick={e => e.stopPropagation()} />
  )
  if (!reason) return sw
  return (
    <>
      <Tooltip open={tip} onOpenChange={setTip}>
        {/* A click or tap opens the reason: preventing the default keeps the trigger's own click from closing it. A tap
            elsewhere closes it. */}
        <TooltipTrigger asChild ref={trigger} onClick={e => { e.preventDefault(); setTip(true) }}>{sw}</TooltipTrigger>
        <TooltipContent className="max-w-64" collisionPadding={16}>{reason}</TooltipContent>
      </Tooltip>
      <span id={reasonId} hidden>{reason}</span>
    </>
  )
}

/** Visual-only switch for rows where the whole row is the button. */
export function SwitchLook({ on, small }: { on: boolean; small?: boolean }) {
  const state = on ? 'checked' : 'unchecked'
  return (
    <span aria-hidden="true" data-size={small ? 'sm' : 'default'} data-state={state} className={cn(switchRootClass, SWITCH)}>
      <span data-state={state} className={switchThumbClass} />
    </span>
  )
}

/**
 * Radix's arrow keys only move focus; picking on that focus makes the selection follow it, as in any radio group.
 * Tab and Shift+Tab never pick (only an arrow, Home or End does), and a click picks through onValueChange.
 */
function useFocusPick(pick: (v: string) => void) {
  // The last key pressed in the group.
  const lastKey = useRef('')
  return {
    onKeyDown: (e: { key: string }) => { lastKey.current = e.key },
    onFocusOf: (k: string) => () => { const moved = /^(Arrow|Home$|End$)/.test(lastKey.current); lastKey.current = ''; if (moved) pick(k) },
  }
}

const PILL = 'h-9 rounded-lg px-3.75 py-0 text-md font-normal text-muted-foreground hover:bg-fill hover:text-foreground data-[state=on]:bg-fill data-[state=on]:text-foreground data-[state=on]:shadow-none'
// Muted text in a picked segment (a count) steps up so it keeps 4.5:1 on the picked fill (--app-picked-muted).
const PICKED = 'data-[state=on]:picked-muted'

/**
 * Segmented control: one pick out of a few, as a radio group. One Tab stop (the picked option); the arrow keys move
 * to the next option and pick it, as in any radio group.
 */
export function Segmented<T extends string>({ value, options, onChange, label, variant = 'track', style, className }: {
  value: T
  /** `pills`: quiet pills with no track, for the switch above a page's title (Plugins). */
  variant?: 'track' | 'pills'
  /** `[value, label]`, where the label can hold a count or other markup; or `[value, label, icon]` for an icon-only option (the label is its accessible name). */
  options: ([T, ReactNode] | [T, string, string])[]
  onChange: (v: T) => void; label: string; style?: CSSProperties; className?: string
}) {
  // A click focuses first, then clicks: the focus picks, and React re-renders before the click, so it sees no change.
  const pick = (v: T) => { if (v !== value) onChange(v) }
  const focusPick = useFocusPick(v => pick(v as T))
  return (
    // Radix empties a single group when the picked item is clicked again; a segmented control always keeps a pick.
    <ToggleGroup type="single" value={value} onValueChange={v => { if (v) pick(v as T) }} aria-label={label} style={style} data-pills={variant === 'pills' || undefined} className={cn(variant === 'pills' && 'gap-1 rounded-none bg-transparent p-0 text-base', className)} onKeyDown={focusPick.onKeyDown}>
      {options.map(([k, t, icon]) => (
        icon ? (
          <Tooltip key={k}>
            <TooltipTrigger asChild>
              {/* TooltipTrigger passes its own data-state (closed, delayed-open) down and it would win over the item's on/off,
                  so the picked look would never show: state it here, which the trigger's merge keeps. */}
              <ToggleGroupItem value={k} data-state={value === k ? 'on' : 'off'} aria-label={String(t)} className={cn('px-2.25 py-1.25', PICKED)} onFocus={focusPick.onFocusOf(k)}>
                <Icon name={icon} size={19} />
              </ToggleGroupItem>
            </TooltipTrigger>
            <TooltipContent>{t}</TooltipContent>
          </Tooltip>
        ) : (
          <ToggleGroupItem key={k} value={k} className={cn(PICKED, variant === 'pills' && PILL)} onFocus={focusPick.onFocusOf(k)}>{t}</ToggleGroupItem>
        )
      ))}
    </ToggleGroup>
  )
}

/** Wrapping pill choices (one pick), for a short set of options that may wrap onto two lines. A radio group underneath. */
export function ChoiceChips<T extends string>({ value, options, onChange, label, disabled }: {
  value: T
  /** `[value, label, icon]` */
  options: [T, string, string][]
  onChange: (v: T) => void; label: string
  disabled?: boolean
}) {
  // Same as Segmented: a click focuses first, then clicks, and the focus picks only after an arrow key.
  const pick = (v: T) => { if (v !== value) onChange(v) }
  const focusPick = useFocusPick(v => pick(v as T))
  // On a phone each 32px chip has a 44px-tall tap area that reaches into the 6px gaps; every gap is 6px, and each chip stays fully tappable.
  const phone = useUi(s => s.phone)
  return (
    <ToggleGroup type="single" value={value} disabled={disabled} onValueChange={v => { if (v) pick(v as T) }} aria-label={label} onKeyDown={focusPick.onKeyDown} className="flex flex-wrap gap-1.5 rounded-none bg-transparent p-0">
      {options.map(([k, t, icon]) => (
        <ToggleGroupItem key={k} value={k} onFocus={focusPick.onFocusOf(k)}
          className={cn('h-8 gap-1.25 rounded-full border border-input bg-card px-3 py-0 text-foreground data-[state=on]:border-foreground data-[state=on]:bg-foreground data-[state=on]:text-primary-foreground data-[state=on]:hover:text-primary-foreground data-[state=on]:shadow-none', phone && TAP_Y)}>
          <Icon name={icon} size={15} />{t}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** Tool mark: official where public/logos/SOURCES.md says so, else a stand-in. Decorative: the name is always next to it. Only on a LogoTile. */
function Logo({ k, size }: { k: string; size: number }) {
  return <img src={logoSrc(k)} alt="" draggable={false} className="flex-none object-contain" style={{ width: size, height: size }} />
}

const logoTileVariants = cva('flex flex-none items-center justify-center border', {
  variants: {
    /** meta 16px (an approval card's meta line, a run report's drafted approval), xs 18px (a logo in a line of text), sm 22px (a menu row, a card's label line), pick 22px with a 13px mark (New Task's idea cards), stack 24px (the opening composer's stack of tools), reads 24px with a 12px mark (what a skill reads, on its card), row 26px (Today's checking card), md 32px (a setup row), source 36px (a Today card's back), lg 46px (a tool row), xl 64px (a tool page). */
    size: { meta: 'size-4 rounded-xs', xs: 'size-4.5 rounded-xs', sm: 'size-5.5 rounded-sm', pick: 'size-5.5 rounded-sm', stack: 'size-6 rounded-sm', reads: 'size-6 rounded-sm border-0', row: 'size-6.5 rounded-scene-tile', md: 'size-8 rounded-md', source: 'size-9 rounded-lg', lg: 'size-11.5 rounded-xl', xl: 'size-16 rounded-2xl' },
    /** A round tile (the composer's stack of tools). */
    round: { true: 'rounded-full', false: '' },
    /** `logo` holds a mark; `count` is the "+N" after a stack of them (the composer's tools), at the same size. */
    tone: { logo: 'border-border bg-logo-tile text-logo-tile-foreground', count: 'border-input bg-card text-2xs font-semibold text-foreground-3' },
  },
  defaultVariants: { size: 'lg', round: false, tone: 'logo' },
})
const LOGO_SIZE = { meta: 12, xs: 12, sm: 14, pick: 13, stack: 16, reads: 14, row: 16, md: 16, source: 20, lg: 23, xl: 30 } as const

/**
 * Light tile holding a logo. Every logo sits on one, at any size (an 18px chip in a line of text up to the 64px tile),
 * because tool marks are drawn for a light ground and some vanish on a dark card.
 */
export function LogoTile({ k, size, round, className }: { k: string; className?: string } & Omit<VariantProps<typeof logoTileVariants>, 'tone'>) {
  return (
    <span data-logo={k} className={cn(logoTileVariants({ size, round }), className)}>
      {/* A round tile's glyph is 2px smaller, so its corners keep about 3px from the circle. */}
      <Logo k={k} size={LOGO_SIZE[size ?? 'lg'] - (round ? 2 : 0)} />
    </span>
  )
}

/** "+N" more logos after a stack of round `LogoTile`s, on a round tile of the same `size`. Decorative: the stack's label says it. */
export function LogoCount({ n, size, className, ...rest }: Omit<ComponentProps<'span'>, 'children'> & { n: number; size: VariantProps<typeof logoTileVariants>['size'] }) {
  return <span aria-hidden="true" {...rest} className={cn(logoTileVariants({ size, round: true, tone: 'count' }), className)}>+{n}</span>
}

/**
 * The brand's own logo, whole on a light tile (never cropped or stretched), else its first letter: with no logo, or one that
 * didn't load. Decorative: the brand's name or the row's title is next to it. `sm` 26px (Settings' menu), `lg` 52px (its row).
 */
export function BrandTile({ brand: { name, logoUrl }, size = 'sm' }: { brand: { name: string; logoUrl: string | null }; size?: 'sm' | 'lg' }) {
  // By its URL, so the next logo gets its own try.
  const [failed, setFailed] = useState<string | null>(null)
  const logo = logoUrl !== null && logoUrl !== failed
  return (
    <span aria-hidden="true" data-brand-tile={logo ? 'logo' : 'letter'} className={cn('flex flex-none items-center justify-center overflow-hidden font-semibold',
      size === 'lg' ? 'size-13 rounded-xl text-xl' : 'size-6.5 rounded-md text-sm',
      logo ? cn('border border-border bg-logo-tile', size === 'lg' ? 'p-1.5' : 'p-0.5') : 'bg-primary text-primary-foreground')}>
      {logo ? <img src={logoUrl} alt="" draggable={false} onError={() => setFailed(logoUrl)} className="size-full object-contain" /> : [...name.trim()][0]?.toUpperCase()}
    </span>
  )
}

const cardFaceVariants = cva('bg-card text-card-foreground', {
  variants: {
    /** `today-slab`: Today's ring cards and New Task's cards, a lit top edge fading into the card colour over a deep shadow. */
    variant: { 'today-slab': 'bg-slab' },
    /** Lifted off the page (a card under the pointer): a deeper shadow and a brighter edge. */
    lifted: { false: 'shadow-slab', true: 'shadow-slab-lift' },
  },
  defaultVariants: { variant: 'today-slab', lifted: false },
})

/**
 * A card's face: its fill and shadow only. The card sets its own size, radius, padding and layout. `asChild` puts the face
 * on the one child (a card that is itself a button), so its shadow sits on the element that clips the card's corners.
 */
export function CardFace({ variant, lifted, asChild = false, className, ...rest }: ComponentProps<'div'> & VariantProps<typeof cardFaceVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'div'
  return <Comp data-card-face={variant ?? 'today-slab'} className={cn(cardFaceVariants({ variant, lifted }), className)} {...rest} />
}

/** A small round dot. Color it with a token class (`className="bg-warning"`). */
export function Dot({ size = 7, className }: { size?: number; className?: string }) {
  return <i aria-hidden="true" className={cn('inline-block flex-none rounded-full', className)} style={{ width: size, height: size }} />
}

/**
 * "Act" / "Run" tag on things included in a later stage. Its tooltip says what the lock means; screen readers get it in
 * the text. `strong` on a selected row, where muted text and the faint outline fall under contrast.
 */
export function StageTag({ tag, icon = true, size = 'default', strong }: { tag: string; icon?: boolean; size?: 'default' | 'lg'; strong?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex items-center gap-0.75 rounded-full border font-strong', strong ? 'border-tag-edge-strong text-foreground-3' : 'border-input text-muted-foreground',
          size === 'lg' ? 'h-6 pr-2.25 pl-1.75 text-xs' : 'h-5 pr-1.75 pl-1.25 text-2xs')}>
          {icon && <Icon name="lock" size={size === 'lg' ? 13 : 12} />}<span className="sr-only">Locked, included in a later stage: </span><span>{tag}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>Included in a later stage</TooltipContent>
    </Tooltip>
  )
}

/** The agent's three-dot mark, only while a chat answer loads (InhouseMark signs the agent's work everywhere else). Animated (goo filter) while the agent works. Blue: running. `live` forces it on or off (the demo's animate switch otherwise decides). */
export function AgentMark({ color = 'var(--brand)', scale = 1, live: force }: { color?: string; scale?: number; live?: boolean }) {
  const demo = useUi(s => s.animateMark)
  const live = force ?? demo
  const dot = (cls: string, a: string) => (
    <i className={cn('absolute rounded-full bg-current', cls, live && a)} />
  )
  return (
    <span aria-hidden="true" className={cn('relative inline-block size-6 flex-none', live && 'goo')} style={{ color, zoom: scale }}>
      {dot('agent-dot-1', 'animate-mark-1')}
      {dot('agent-dot-2', 'animate-mark-2')}
      {dot('agent-dot-3', 'animate-mark-3')}
    </span>
  )
}

/** SVG goo filter used by AgentMark. Render once. */
export function GooDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden="true">
      <defs>
        <filter id="goo">
          <feGaussianBlur in="SourceGraphic" stdDeviation="1.2" result="b" />
          <feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" />
        </filter>
      </defs>
    </svg>
  )
}

/**
 * The Inhouse mark: it signs the agent's work. A file, not inline shapes: the tile is its own container and keeps its colors
 * on every ground. Up to 16 px it is the browser tab's icon, which is drawn on a 16 px grid.
 * `landing` marks the sidebar's own, where the startup logo lands (shell/Handoff.tsx).
 */
export function InhouseMark({ size, className, landing }: { size: number; className?: string; landing?: boolean }) {
  return <img src={size > 16 ? '/mark.svg' : '/favicon.svg'} alt="" width={size} height={size} draggable={false} data-mark-landing={landing} className={cn('flex-none', className)} />
}

/** Full-shell Turrell Skyspace skylight cove: hero intensity on Today and blank New chat, softly quieted in an active chat. */
export function SkyspaceBackground({ mode = 'hero', offset = 'none' }: { mode?: 'hero' | 'subtle'; offset?: 'full' | 'rail' | 'none' }) {
  return (
    <div aria-hidden="true" data-skyspace={mode} data-skyspace-offset={offset} className={cn('pointer-events-none absolute inset-0 -z-1 overflow-hidden transition-opacity duration-300', mode === 'subtle' && 'opacity-35')}>
      <div className="skyspace-room absolute inset-0" />
      <div className="skyspace-cove" />
      <div className="skyspace-inner" />
    </div>
  )
}

// left-window-center: on desktop the middle of the room right of the sidebar, so a window never covers it (index.css).
const windowVariants = cva('left-window-center flex max-w-none bg-window-surface -translate-x-1/2 translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-none', {
  variants: {
    /**
     * sm 420px (a question, a short notice, set lower on the screen), md 600px (Help), lg 960px (the file viewer), wide
     * 960px set lower for a short window (the review window), xl 1120px (the trace), fill the whole screen with no frame of
     * its own (the media viewer, which draws its own ground). The Plugins pages' own look (index.css `.plugin-dialog`):
     * connect 460px, change 480px (reviewing a connector's actions), question 420px.
     */
    size: {
      sm: 'top-window-sm max-h-window-max w-window-sm',
      md: 'top-window max-h-window-max w-window-md',
      lg: 'top-window-lg max-h-window-max-lg w-window-lg',
      wide: 'top-window-wide max-h-window-max-wide w-window-lg',
      xl: 'top-window max-h-window-max w-window-xl',
      fill: 'inset-0 translate-x-0 rounded-none border-0 bg-transparent shadow-none',
      connect: 'plugin-dialog',
      change: 'plugin-dialog',
      question: 'plugin-dialog',
    },
    /** Where it stacks (the one order in index.css): `window` for most, `trace` over a window, `viewer` over the
     * sheet or window the media viewer was enlarged from, `confirm` over everything it can be opened from. */
    layer: { window: 'z-window', trace: 'z-trace', viewer: 'z-viewer', confirm: 'z-confirm' },
  },
  defaultVariants: { size: 'md', layer: 'window' },
})
/** The Plugins pages' dialogs: they rise into place over their own scrim (index.css `.plugin-dialog`). */
const isPluginSize = (size: VariantProps<typeof windowVariants>['size']): boolean => size === 'connect' || size === 'change' || size === 'question'
const SCRIM_LAYER = { window: 'z-window-scrim', trace: 'z-trace-scrim', viewer: 'z-viewer-scrim', confirm: 'z-confirm-scrim' } as const

/**
 * Centered window with scrim (trace, team, files), on the shadcn Dialog: focus stays inside, Escape and a click on the
 * scrim close it, and focus goes back to what opened it. Every window is `bg-window-surface` (a question, the trace and
 * the file viewer too); `className` only places or sizes its insides. It opens with focus on the window itself, so Close
 * shows no focus ring or tooltip until someone tabs to it.
 */
export function Window({ onClose, label, size, layer, className, children, initialFocus, closeFocus, keepTrigger }: {
  onClose: () => void; label: string; className?: string; children: ReactNode
  /** CSS selector, inside the window, of what gets focus first. Default: the window itself. */
  initialFocus?: string
  /** On close, focus this instead of what opened the window (return null to use the opener). */
  closeFocus?: () => HTMLElement | null
  /** A placeholder frame (Suspense fallback): it hands the opener on to the real window that replaces it, and gives focus
   *  back itself only when it was closed before that window came. */
  keepTrigger?: boolean
} & VariantProps<typeof windowVariants>) {
  const content = useRef<HTMLDivElement | null>(null)
  const before = useRef<HTMLElement | null>(null)
  const plugin = isPluginSize(size)
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        ref={content}
        aria-label={label}
        aria-describedby={undefined}
        showCloseButton={false}
        // No open or close motion, like the app's windows before Radix (and screenshots catch them fully drawn). A Plugins
        // dialog has its own.
        overlayProps={{ className: cn(plugin ? 'plugin-scrim' : NO_MOTION, SCRIM_LAYER[layer ?? 'window']) }}
        onOpenAutoFocus={e => {
          before.current = claimTrigger()
          if (keepTrigger) rememberTrigger(before.current)
          e.preventDefault()
          const first = initialFocus ? content.current?.querySelector<HTMLElement>(initialFocus) : null
          ;(first ?? content.current)?.focus()
        }}
        // A placeholder's opener is still there to claim unless the real window took it; then that window holds focus, and
        // giving it back to what has it changes nothing.
        onCloseAutoFocus={e => { e.preventDefault(); restoreFocus(keepTrigger ? claimTrigger() : closeFocus?.() ?? before.current) }}
        // Escape stays with the screens (App closes overlays, the Library steps back one layer at a time), as before Radix.
        // Closing here too would close two layers on one press.
        onEscapeKeyDown={e => e.preventDefault()}
        onPointerDownOutside={keepForToast}
        onInteractOutside={keepForToast}
        // The window's ground: its rows' hover and its inset wells step off it (index.css).
        data-surface="window"
        data-window={plugin ? size : undefined}
        className={cn(windowVariants({ size, layer }), !plugin && NO_MOTION, className)}>
        {children}
      </DialogContent>
    </Dialog>
  )
}

// oxlint-disable-next-line react/only-export-components -- page.tsx exports components (and their prop types) only.
export * from './page'
// oxlint-disable-next-line react/only-export-components -- chrome.tsx only exports components
export * from './chrome'
