# Choosing and drawing charts

Start from the question, not the chart type.

| The reader asks | Show | Page | Deck | PDF |
|---|---|---|---|---|
| Is it enough? | Bars with one limit line | `bars(limit=)` | `hbar(limit=)` | `bar_chart(limit=)` |
| Who's biggest, what share? | Ranked list with share bars | `ranked()` | `hbar()` | `bar_chart()` |
| What moved up and down? | Bars from a middle line | `changes()` | `change_bars()` | your own, `figure()` |
| How did it go over time? | Line, last period in grey | `lines(prev=)` | `lines()` | `line_chart()` |
| How was each period? (12 or fewer) | Columns | `columns()` | `vbar()` | your own |
| How far from its own target? | Bullet bars | `bullets()` | your own | your own |
| What should we do? | A decision for each item | `decisions()` | `table()` | `table()` |
| What's the exact number? | A table | `table()` | `table()` | `table()` |
| Two or three numbers | A sentence | | | |

## Rules

- **The title is the finding, and the chart proves that finding.** If the title is about mornings, mornings is the bar in the main colour and the others are pale (`highlight=`).
- **Name things where they are**: at the end of the line, beside the bar. A legend is a last resort.
- **Dashed or outlined means unfinished** (this week so far) and nothing else. Last period is solid grey.
- **Bars start at zero.** Never cut them to exaggerate. When one item is so large that it flattens the rest, leave it out and say so in the sub line ("The summer camp, £9,400, is off this scale").
- **One unit per chart.** Two measures are two charts, never two axes.
- **Colour**: the main one for the point, the rest pale. Red only for the items past the limit. Only categories of equal weight get a set: `Palette(palette).series(n)`, up to five, still labelled. Give your own as `series` in the palette, or let the kit work one out from the accent. Both are measured for red-green colour blindness, and a WARN names a pair that's too close.
- **Direct values or an axis, not both** for short lists.
- Pies, donuts, gauges, 3D and word clouds: never. A share is a ranked list.
- **Fewer than four values** isn't a chart. Fewer than eight points isn't a sparkline.

## Making a chart worth looking at

Decoration isn't what makes a chart feel finished. These do:
- the line that decides it, labelled in words ("Pays for itself at 60%");
- one annotation at the moment something happened, if the data or the person tells you what happened;
- a sort order that means something;
- enough height for the shape to be seen: a row stretches its charts, so don't pair a tall one with a stub.
