# Today "Needs you" cards: size options

Files in this folder:

- `a.html`, `b.html`, `c.html`: the whole Today screen in a 1440 x 900 window, light theme, with the app's real tokens, Geist, the Material Symbols subset and the Shopify and ShipBob logos embedded (no external assets). There are A, B and C tabs at the top right. On a smaller screen the window zooms to fit, so you always see all of it.
- I built the three files from one template (`../../measure/gen.py`), so the sidebar, top bar, greeting and composer are the same in all three and only the cards change.
- I worked out line counts from Geist's own glyph widths (`../../measure/layout.py`, fontTools, no kerning) and heights from the CSS box math. Kerning only makes text narrower, so a real line can wrap the same or less, never more.
- I didn't open the files in a browser (the brief said not to).

## 1. What the code renders today

Two numbers in the brief are off. ui-base redefines the type scale (`app/src/ui-base.css:351-361`), so `text-xl` is 18px, not 20, and `text-base` is 14px, not 16.

| Part | Value at 1440 | Where |
|---|---|---|
| Card row | 1000px page-wide minus 2 x 32px padding = 936px | `index.css:131,142`, `Today.tsx:133` |
| Columns | `minmax(420px, 1fr)` with a 16px gap, so 2 x 460px | `index.css:229`, `page.tsx:95,98` |
| Composer and every other Today state | 720px (`--app-today-column`) | `index.css:138`, `Today.tsx:47`, `Composer.tsx:274` |
| Overhang | the card row sticks out 108px past the composer on each side | |
| Card | radius 16, `shadow-card`, no border | `Today.tsx:311` |
| Body padding | 16 top, 16 right, 22 left (22 = footer inset 8 + footer padding 14, so the title lines up with the lightbulb) | `Today.tsx:312` |
| Label line | min height 28px; Urgent badge `lg` (24px tall, 12px text); area 13px medium; logos 22px round; ··· 28px | `Today.tsx:313-323` |
| Title | 12px above it, 18px semibold, line height 1.375 (24.75px), tracking -0.01em | `Today.tsx:338` |
| Sub | 6px above it, 14px at 1.45 | `Today.tsx:339` |
| Amount row | at least 14px of space above it; amount 24px semibold, line height 1; note 13px muted; 16px below | `Today.tsx:341-345` |
| Footer | 8px inset, radius 12, `bg-muted`, 14px padding, 12px gap; 13px text, held at least 2 lines tall (37.7px, `--app-today-status: 2lh`); Ask Inhouse is a 32px button | `index.css:253`, `Today.tsx:348-356` |
| Space above the cards | 20px under the status pill | `Today.tsx:303` |

Heights with the sample data:

- Card 1 is 255px tall: its suggestion only gets 280px across, so it wraps to 3 lines. Card 2 stretches to 255px to match. Card 3 is 236px.
- The cards take 507px in total.
- The whole docked page needs 830px of the 834px under the top bar. It fits, with 4px to spare.

**A defect today:** in row 1, card 1's footer is 19px taller than card 2's. So the amounts and the tops of the footers in that row don't line up. The 2-line reserve doesn't cover a 3-line suggestion, and an Urgent suggestion is often the long one.

## 2. Common practice for this kind of card

This is the usual range in desktop product UI for an actionable alert card (a title, one line of context, a figure and a suggested action):

| | Usual range | Today | Verdict |
|---|---|---|---|
| Title | 14-16px semibold (18-20px is usually kept for one hero card or a section head) | 18px | a step big |
| Supporting line | 13-14px | 14px | fine |
| Key figure | 18-24px (28px+ when the tile is only a number) | 24px | top of the range |
| Padding | 16-20px roomy, 12-16px compact | 16 and 22px | fine |
| Card width | 340-420px two-up; 640-760px for one reading or feed column | 460px | wide |
| Card height | 130-200px | 236-255px | tall |
| Gaps | 12-16px in a grid, 8-12px in a list | 16px | fine |

So the cards really are big. Most of it comes from the height (a 28px label line, a 2-line footer reserve plus 28px of footer padding) and the 936px row overhanging the 720px column. The padding and the sub are not the problem.

## 3. The options

All three at 1440 x 900, with the same sample data.

| | A, today | B, two columns, tighter | C, one column (my pick) |
|---|---|---|---|
| Card row | 936px | 800px (the composer goes to 800px too, so the edges line up) | 720px (the composer stays at 720px) |
| Card width | 460px | 392px | 720px |
| Gap | 16px | 16px | 12px, with 28px above the list (`mt-7`, the same as Today's other states) |
| Body padding | 16 / 16 / 22 left | 14 / 14 / 18 left | 14 top / 14 right / 12 bottom / 18 left |
| Label line | 28px tall, Urgent badge 24px | 24px, badge 20px (11px text) | 24px, badge 20px |
| Title | 18px / 1.375 | 16px / 1.3 (`text-lg leading-card`) | 16px / 1.3 |
| Sub | 14px | 13px | 14px |
| Amount | 24px | 18px (`text-xl`) | 18px / 1.3, in a right-aligned column on the title's baseline, note under it |
| Note | 13px | 13px | 13px |
| Footer | 8px inset, 14px padding, radius 12, at least 2 lines | 6px inset, 12px padding, radius 10, at least 2 lines | 6px inset, padding 8 / 8 / 8 / 12 left, radius 10, 1 line minimum |
| Footer text room | 280px (the long suggestion takes 3 lines) | 222px (3 lines) | 552px (1 line) |
| Button | 32px | 32px | 32px |
| Card heights | 255 / 255 / 236px | 220 / 220 / 202px | 155 / 155 / 155px |
| Space the cards take | 507px | 438px | 489px |
| Page fit at 900px | 830 of 834px | 761 of 834px | 821 of 834px |

Every size in B and C is already on the app's scale. Neither option needs a new type token.

### A, today (the baseline)

- **Good:** the look the owner likes.
- **Bad:** the cards overhang the composer, the type is a step big, the cards are 236-255px tall and row 1 doesn't line up (see above).

### B, two columns at 800px, tighter

- **Good:**
  - It keeps the exact composition.
  - It has the smallest footprint: each card is about 32% smaller in area, and the cards take 69px less height.
  - The edges line up.
- **Bad:**
  - Lining up the edges means widening `--app-today-column` from 720 to 800. That also widens blank New chat's composer and Today's setup, figures and Try asking columns, which share that token.
  - With only 222px across, long suggestions wrap to 3 lines more often. So row 1 still doesn't line up, just like today.
  - With an odd number of cards, the last one sits alone (as it does now). A day with one card shows a half-width card on the left.
  - A variant at 880px (the chat column) reuses an existing width. It changes the card heights very little, but cuts the overhang less.

### C, one column at 720px, amounts on the right

- **Good:**
  - One axis: the cards, the composer and every other Today state already share the 720px column (`COLUMN` in `Today.tsx:47`). The finding cards are the only thing that breaks out of it today. The composer doesn't change.
  - Urgent comes first and the list reads top to bottom.
  - The amounts form one right-aligned column of tabular figures, so it's quick to see which card costs most.
  - The suggestion fits on one line.
  - No card sits beside another, so nothing can fail to line up, and the 2-line reserve token can go.
  - One card or five look equally right.
- **Bad:**
  - Each card isn't smaller in area (720 x 155 against 460 x 236-255). The cards are shorter and calmer, not smaller.
  - For 3 cards it saves only 18px of height.
  - With 5 or more cards the page scrolls sooner than a grid would: 5 cards take about 823px, against about 760px for two columns. The composer is already docked and the page already scrolls.
  - The amount moves to the right, so this is a real change to the look, not just a resize.
  - The longest sample suggestion uses 549 of the 552px across. If it wrapped, that card would grow 19px.

## 4. Recommendation: C

The owner's "too big" is mostly two things:

- **The overhang:** the card row is wider than everything else on the screen.
- **Heavy type and a tall stack:** 18px titles, 24px figures and a footer reserved at two lines.

C fixes both without touching the composer or any other screen. It also removes today's misalignment for good, and handles the 1-card and odd-count days that two columns can't. B is the right pick only if the owner wants exactly today's composition, smaller. Its price is a wider composer on Today and on blank New chat, and the misalignment stays.

## 5. Exact changes for C

`app/src/screens/Today.tsx`, `FindingCards`:

- Line 303: `<CardGrid size="wide" className="mt-5">` becomes `<div className={cn(COLUMN, 'mt-7 flex flex-col gap-3')}>`, and line 361 `</CardGrid>` becomes `</div>`.
- Line 312: `flex flex-1 flex-col pt-4 pr-4 pl-5.5` becomes `flex flex-col pt-3.5 pr-3.5 pb-3 pl-4.5`.
- Line 313: `min-h-7` becomes `min-h-6`.
- Line 314: `<Badge variant="destructive" size="lg">` becomes `<Badge variant="destructive">` (the default 20px size).
- Lines 337-346 (title, sub, spacer, amount row) become:

```tsx
<div className="mt-1.5 mr-1.5 flex items-baseline gap-6">
  <div className="min-w-0 flex-1">
    <button type="button" onClick={open}
      className="block cursor-pointer rounded-xs text-left text-lg leading-card font-semibold tracking-card after:absolute after:inset-0 after:rounded-2xl">{p.title}</button>
    <div className="mt-0.5 text-base text-pretty text-foreground-3">{p.sub}</div>
  </div>
  <div className="flex max-w-40 flex-none flex-col items-end text-right">
    {amount && <span className="text-xl leading-card font-semibold tracking-stat tabular-nums">{amount}</span>}
    <span className="mt-0.5 text-sm text-pretty text-muted-foreground">{p.costNote}</span>
  </div>
</div>
```

  The DOM order stays title, sub, amount, note, so a screen reader hears the amount with its note.
- Line 348: `mx-2 mb-2 flex gap-3 rounded-xl bg-muted p-3.5` becomes `mx-1.5 mb-1.5 flex gap-3 rounded-lg bg-muted py-2 pr-2 pl-3`.
- Line 351: drop `min-h-today-status`.

`Loading` (lines 276-291), so the skeleton has the same shape:

- `<div className="mt-7">` becomes `<div className={cn(COLUMN, 'mt-7')}>`.
- `<CardGrid size="wide" aria-hidden="true">` becomes `<div aria-hidden="true" className="flex flex-col gap-3">`.
- Each skeleton card's `min-h-47.5 ... p-4.5` becomes `min-h-38.75 ... pt-3.5 pr-3.5 pb-3 pl-4.5` (155px).

Phone stays as it is (decision 0031): branch the middle block on `phone` and keep today's stacked markup there, the way the footer already branches.

Tokens to remove once nothing uses them:

- `--app-grid-cards-wide` (`index.css:229`), `--grid-template-columns-cards-wide` (`index.css:456`), `'cards-wide'` in `lib/merge-config.ts:32`, and `wide` in `CardGrid` (`ui/page.tsx:95`).
- `--app-today-status` (`index.css:253`), `--spacing-today-status` (`index.css:448`), and `'today-status'` in `lib/merge-config.ts:21`.
- Update `DESIGN_APP.md`'s "Card grids" row. It's already stale: it says `cards` is Today's grid.

Checks:

- `npm run lint` (token and app rules: no arbitrary values are used above).
- `npm run typecheck`.
- `test:visual` baselines change on purpose, so run the baselines workflow.
- No e2e spec measures `data-finding` geometry (I searched for it and found none).

## 6. Exact changes for B, if picked instead

- `index.css`: `--app-today-column: 800px` and `--app-grid-cards-wide: repeat(auto-fill, minmax(min(340px, 100%), 1fr))`.
- `FindingCards`: wrap the grid in `COLUMN`, then make these class changes:

| Part | Change |
|---|---|
| Body | `pt-3.5 pr-3.5 pl-4.5` |
| Label line | `min-h-6`, Badge at its default size |
| Title | `mt-2 text-lg leading-card` |
| Sub | `mt-1 text-sm` |
| Spacer | `min-h-3` |
| Amount | `text-xl` |
| Amount row | `pb-3` |
| Footer | `mx-1.5 mb-1.5 gap-2.5 rounded-lg p-3` |

## Not shown

- The freshness line that `StatusRow` puts beside the pill when there are cards (`Today.tsx:173`). The brief listed only the pill.
- The sidebar and top bar are drawn from the real components, but simplified.

## Ideas not done

- B at 880px, so Today's column matches the chat column: the composer keeps its width when a chat starts from Today.
- Past 4 findings, fold the rest under a quiet "Show 2 more" row, so C never pushes the composer far down.
- For B, CSS subgrid would line up the footers in a row exactly, without reserving 2 lines.
