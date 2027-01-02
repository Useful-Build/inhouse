# DESIGN.md - Inhouse

## 1. The design bar

Every screen must be effortless to use without instructions (one clear primary action, minimal steps, must-haves only) and finished to a high craft. Fewer elements, each one sharp; fewer words, never sloppy. Design real interactive states (default, hover, focus, active, disabled, loading, empty/error) using realistic content, with full keyboard navigation, visible focus rings, reduced-motion support, and zero clipped text or sideways scroll at 1440px, and narrow desktop windows down to about 1024px must not clip. Desktop web is the product; phone is frozen (see [decision 0031](docs/decisions/0031-desktop-first-phone-frozen.md)): design and review no phone layout.

**Who it's for:** members and admins run a brand. They're non-technical to semi-technical, never developers, and they want outcomes. Show what happened, what it means for the business and what to decide, in plain words. Leave out mechanics (run ids, step timings, costs per run, model or tool-call detail); if anything technical must exist, it lives behind one deliberate "full trace" link. When in doubt, cut the element.

## 2. Inhouse look and palette

Pure gallery monochrome for ~95% of chrome (Obsidian and Slate Ink: `#fafafa` / `#111113` canvas, `#ffffff` / `#19191c` cards, `#151517` / `#ededef` ink) paired with quiet deep Sapphire as the sole brand accent (`#1f44a8` light, `#7b9ef0` dark), harmonized amber warning, terracotta destructive, and `--app-success` green.

Typography is self-hosted Geist and Geist Mono; icons are Material Symbols Rounded, plus a few glyphs we draw ourselves where Material's shape doesn't sit right (`DRAWN_ICONS` in `app/src/components/ui/icon.tsx`: such as `search`, a rounder lens with a short handle, and `side_panel`, the sidebar's button). A drawn glyph uses the font's own stroke for its size and weight and is checked with the rest by `scripts/check-icons.mjs`; never draw a one-off icon in a screen. Surfaces separate via hairlines and calm elevation. Today and blank New Task use `SkyspaceBackground`. Never add decorative gradients, neon glow, glassmorphism (one exception: the mode picker's pill, only while it moves), emoji icons, or decorative status dots on badges.

One count badge (`CountBadge` in `app/src/ui/chrome.tsx`, a sapphire tint pill) means "this many waiting" everywhere: the Approvals row and the notifications bell. It shows nothing at zero, and the bell caps it at "9+".

The sidebar: the header holds the Inhouse mark (`InhouseMark`, a house in its own sapphire tile, artwork in `brand/lights-on/`) with "Inhouse" on its line (the brand or agent name under it), then Search and the bell; under it "+ New Task" is a full-width soft button (card fill, hairline). A hovered row takes `bg-side-hover`; the selected row takes the soft fill one step stronger (`bg-fill-hover`), ink text at the rows' regular weight and the same outline icon, with no edge marker.

Whatever is switched on, picked or open is ink (`--primary`), never sapphire: every switch, round choice, picked card and open file card, on every page. Build a control from `src/ui`, so it behaves as shadcn/ui on Radix does; only its look is ours.

Settings opens beside the app: the sidebar shows as its icon rail (its button still expands it), then Settings' own menu, then the page. It is never a full page of its own or a window.

## 3. Ownership: ui-base vs Inhouse

Inhouse runs on `Useful-Build/ui-base` (shadcn/ui on Radix + Tailwind v4).

- Base-owned (never edit): `app/src/ui-base.css`, `app/src/components/ui/*.tsx` (except `icon.tsx`), `icon-names.ts`, `app/src/lib/utils.ts`, `app/scripts/check-tokens.mjs`, `app/DESIGN_SYSTEM.md`.
- App-owned (edit here): `app/src/index.css`, `app/src/components/ui/icon.tsx`, `app/src/lib/merge-config.ts`, `app/src/ui/`, `app/scripts/check-tokens.allow.json`, `app/DESIGN_APP.md`.
- The base's regression suite (`playwright.ui.config.ts` and `e2e/ui/`, see `app/DESIGN_SYSTEM.md`) isn't installed in this repo. If it's added, `app/e2e/ui/routes.ts` is app-owned, and the suite is a heavy Playwright run (`AGENTS.md` §4).
- Updating the base: `npx shadcn@4.23.0 add Useful-Build/ui-base/update -y --overwrite` (see `app/DESIGN_SYSTEM.md`; never re-add `base`).

## 4. Hard UI rules (enforced by `npm run lint`)

- Tokens only: never write hex colors, `rgb()`, named CSS colors, or stock Tailwind palette classes (`bg-zinc-100`, `text-red-500`) outside `ui-base.css` and `index.css`. Use semantic role classes (`bg-card`, `text-muted-foreground`, `border-border`).
- New app tokens: name them `--app-*`, set values in both `:root` and `.dark` in `src/index.css`, map them in `@theme inline`, and register their class in `src/lib/merge-config.ts` so `cn()` keeps them.
- No arbitrary values or static inline styles: avoid `w-[330px]` or literal `style={{ ... }}` in `.tsx`. Only data-computed styles (such as a chart bar height) pass.
- Components and icons: screens import from `src/ui/` (not `components/ui/` directly) and render icons through `<Icon name="..." />`. Always use Radix primitives for dialogs, menus, popovers, sheets, selects, tooltips, and accordions. Never use native `title` tooltips.

## 5. Dark mode

Dark is decided per token, never inverted. Every `:root` override in `src/index.css` needs an explicit `.dark` counterpart. Surfaces climb in cool obsidian steps: page `#111113`, card `#19191c`, window/panel `#1f1f24`, menu/popover `#242429`. Keep hover (`bg-accent`), open, and selected (`bg-fill-hover`) distinct with at least 4.5:1 text contrast. Never dim locked or handled content with opacity; use `text-foreground-3` or `text-done`.

## 6. UI copy and house voice

- Short, plain, declarative sentences. Use contractions (`it's`, `don't`, `you're`).
- Sentence case for all headings, buttons, nav items and dialog titles. Exceptions: "New Task" (the action and a new task's name; Wasim, 2026-12-14), "Recent Tasks" (the sidebar's heading; Wasim, 2027-01-01), and the two section titles "Task Models" and "Image Models" on Settings > Models (Wasim, 2026-12-30).
- Small labels (a card's or list's heading, a stamp, a column name) have one style: the app's font at 13px, medium weight, quiet gray, never all capitals and no wide letter spacing. One word gets a capital ("Deleted"), two words get two ("Next Check"), three or more read like a sentence ("How I found this"). File types, currency codes, AM and PM, initials and shortcut keys stay as they are. Today's band chips keep their colours (Wasim, 2027-01-01).
- Buttons are verb plus object ("Save changes", "Approve draft", never "Submit", "Click Here", or "Get Started").
- Inhouse is an agent, not a chatbot: on screen it's a "task", never a "chat" (New Task, Recent Tasks). Code identifiers, routes and tables keep their chat names.
- No em or en dashes, no exclamation marks, no emoji, no Oxford comma in UI copy ("X, Y and Z"), and no AI hype words (`seamless`, `supercharge`, `unleash`, `effortless`, `elevate`).
- Never add helper text or subtitles that restate the heading; only add helper text when it prevents a real user mistake.

## 7. Deep lookup references

- Base token catalog and scales: `app/DESIGN_SYSTEM.md`
- Inhouse `--app-*` table, z-index layers, window/toast rules, and `src/ui` props: `app/DESIGN_APP.md`
