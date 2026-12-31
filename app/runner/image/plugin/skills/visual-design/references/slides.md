# Decks

```python
import sys; sys.path.insert(0, "<skill folder>/scripts")
from deckkit import *
d = Deck("Spring term review", "Fern Street Pottery", palette={"accent": "#2F6B4F", "support": "#D9B45B"}, register="boardroom", use="spoken")
...
d.save("outputs/spring-term-review.pptx")
```

- **palette**: the one in your plan. Needed: there's no default. A dark `ground` makes a dark deck, for a big screen.
- **register**: `boardroom` (reviews, budgets: a deep cover from the palette), `brand` (pitches, launches: fields in the main colour), `editorial` (serif titles: only when the brand's own type is a serif).
- **use**: `spoken` (someone presents it: fewer words, larger type) or `read` (it's sent round: whole sentences are fine). Ask yourself which; when they say "send", it's `read`.

## Story first

Write one line per slide before any code: the layout and its title. Reading the titles alone should tell the story. The opener already says the point ("Full evenings, empty mornings"). Use the number of slides they asked for, else 5 to 8. No agenda and no thank-you slide.

- **A review**: opener, the numbers, what moved them (one chart a slide), the risk, what to do.
- **A pitch**: opener with the product, the range, why it pays for them, an easy first order, the ask.
- **A decision**: opener with the recommendation, what's wrong now, the options, the plan as a table, what to approve.

## Layouts

| Method | For |
|---|---|
| `opener(title, subtitle, meta, picture)` | 2 to 8 words that say the point. `picture` fills the right half |
| `verdict(claim, proof, figures)` | One claim in big type |
| `scoreboard(title, items, note, draw)` | 2 to 4 numbers, first is largest. Add `draw` so the slide's lower half works too |
| `number(title, value, context, side)` | One figure that is the point |
| `chart(title, draw, takeaway, detail)` | A chart on two thirds, what it means on the rest |
| `compare(title, left, right)` | Two sides |
| `three(title, items)` | Three parallel points, open columns |
| `gallery(title, items)` | 2 to 5 products with picture, name and price |
| `panels(title, items)` | 2 or 3 full-height colour fields: rooms, packages, seasons |
| `steps(title, steps)` | 3 to 6 things in order |
| `table(title, header, rows, highlight, total, takeaway)` | Up to 7 rows and 6 columns, editable |
| `divider(text)` | Only in decks of 12 or more |
| `closer(ask, steps, contact)` | What you want, and up to 3 next steps with who and when |

`draw` gets a matplotlib axis: `lambda ax: hbar(ax, names, values, highlight="Mornings", fmt=pct, limit=(.6, "Pays for itself at 60%"))`. Also `vbar`, `change_bars` and `lines`.

- **Never the same layout three times in a row**, and never a slide of only text beside another.
- Titles: 4 to 10 words, two lines at most, no full stop.
- `source=` on every slide with numbers. `notes=` with what to say, when it's spoken.
- If something doesn't fit, cut words, then split the slide. Don't shrink the type: 18 pt is the floor for text people must read, 10 pt for a source line.
- Your own slide: `s = d.content("own", title, source)`, then `d.text`, `d.figure`, `d.picture` on the grid (`col(i)`, `span(n)`). Set fonts through `d.text`, never `paragraph.font`: PowerPoint can fall back to its default size there.
- A deck built without `Deck` that has speaker notes: run `keynote_safe(path)` on it, or Keynote won't open it.

## Pictures

Their photos first, attached or in the Library (showing.md says how; `fill_picture` crops, never stretches). For a photo or an illustration, use `make_image` (with the `images` skill, and `for_file: true` so the chat shows the deck, not the picture), then the file it puts in `inputs/`. When that isn't there, draw the product: `art(name, w, h, draw, ground)` for flat shapes, or `material.py` for cloth, wood, paper and glaze. See showing.md. Never a stock-style icon in a circle.
