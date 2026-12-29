# Tells

What makes a file read as generated, how much each tell is worth, and when it's fine. "Strong" tells were rare on professional sites in published counts and common on generated ones. "Weak" ones also appear on good human work, so they only count in a stack. The names are what `slop_check.py` prints and what `--keep` takes. Three different tells fail a file. Tells about the same boxes (`identical-cards`, `nested-cards`, `one-radius`, `border-shadow`, `soft-shadow`) count once between them.

## Whole looks (each fails on its own)

| Name | What it is | Keep when |
|---|---|---|
| `cream-serif-clay` | Warm cream page, serif headline, clay or terracotta accent | The brand's own material shows all three |
| `violet-gradient` | Purple or indigo gradient | It's in the logo |

Three more to know by eye, because a checker can't judge them:
- **Near-black page with one bright accent.** Fine for a screen on a wall. Wrong for anything read, sent or printed. (`dark-neon` counts it as one tell when the accent is neon.)
- **The hairline broadsheet.** Serif headline, thin rules everywhere, a teal or clay accent, small muted labels. It's what a model makes when told to avoid the first two looks. If you see it, take away the serif or the rules, and use a colour the subject owns.
- **Black, grey and one red.** What's left when every colour was avoided. Choose a palette.

## Colour

An unusual or bright palette isn't a tell. These are.

| Name | Strength | Instead | Keep when |
|---|---|---|---|
| `violet` (the bright indigo) | strong | A colour chosen for the subject | It's the brand's, or the subject really is that colour |
| `cream` | medium, only with a serif or a clay accent | Change one of the two | The brand owns them |
| `gradient`, `gradient-text` | strong | Flat colour | A ramp that encodes data |
| `rainbow` | medium | A quiet tone for context, one colour for the point | Every item must be told apart and there are five at most |
| `accent-word` | strong | One style per headline | Never |

## Layout

| Name | Strength | Instead | Keep when |
|---|---|---|---|
| `identical-cards` | strong in a stack | Size by importance, open columns, or a table | The items really are equal (five products in a range) |
| `nested-cards` | strong | One container level | Never |
| `one-radius` | medium | Square, or smaller corners on smaller things | The brand's shapes are round |
| `border-shadow`, `soft-shadow` | medium | A hairline or space | Something floats over something else |
| `side-stripe` | strong | Full hairline, pale tint or nothing | Never |
| `title-underline` | strong (slides) | Space | It's in the person's template |
| `split-panel` | weak (slides) | One ground a slide | One picture fills a half |
| `centred` | medium | Left | A cover, an invitation, a single number |
| `glass`, `blob` | strong | Opaque surface, nothing | Never |

## Labels and type

| Name | Strength | Instead | Keep when |
|---|---|---|---|
| `eyebrow`, `pill-badge` | strong | Delete it: the heading already says it | A chapter name in a long report's running header |
| `caps` | medium | Sentence case | A real code or acronym |
| `numbered` | strong | Delete | Steps someone follows in order |
| `meta-string` | medium | A sentence, or items with space between | A single byline |
| `mono` | medium | The text font with tabular figures | Code, order numbers |
| `heavy` | weak | 600 at most, but larger | The brand's own font is heavy |
| `fonts` | medium | One or two families | A template uses more |
| `icon-tile`, `emoji` | strong | Words, or ▲ and ▼ for a change | The team writes with emoji in that channel |
| `arrow` | weak | Drop it | A real "next" control |

## Words

| Name | Strength | Instead | Keep when |
|---|---|---|---|
| `hype` | strong | What happened, with the number | A quote |
| `slogan` | strong | One literal sentence | The brand's own line |
| `explains-itself` | strong | Delete, or state a fact | An instruction the reader needs ("Drag to change the margin") |
| `says-it-twice` | medium | Delete, or give the unit and period | Never |
| `greeting` | medium | The finding, or the ask | A letter or an email |
| `proof` | strong | Leave it out | The person gave you the fact |
| `invented` | strong | A real name from the person or the data, or none | Their customer really is called that |
| `dashes` | weak | A full stop or a comma | The team writes that way |
| `motion` | medium | Show the final state | They asked for animation |

## What a checker can't see

- Three findings that all say the same thing.
- A chart that proves a different point from its title.
- A layout copied from the last file you made for this team.
- **The sterile default.** White, thin grey boxes, no focal point: every tell removed and nothing put in its place. Go back to the one bold thing in the plan.
- Made-up detail: a founding year, a quote, a "since 1987", a customer count. Never.
