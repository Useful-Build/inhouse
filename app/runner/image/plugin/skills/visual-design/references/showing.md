# Showing a thing: launch pages, pitches, newsletters

Here the picture does the work. A page of tidy cards about a product nobody can see is the generic answer.

## Pictures, in this order

1. **Their photos**, unless they asked for a made picture: attached (in `inputs/`), in the Library (find with `library_search`, bring in with `library_get`) or from an app they connected. Look before you make one. A Library picture "made by the agent" isn't proof of the product: prefer an uploaded one, and if you use it, say what it is. Crop them well and large.
2. **A made picture**: for a photo or an illustration, load the `images` skill and use `make_image` with `for_file: true` (the chat then shows your file, not the picture), then use the file it puts in `inputs/`. That skill says when a picture needs their photo and when their description is enough.
3. **A drawing of the real thing**, when image making isn't there, in its real colours, with `material.py`:

```python
import sys; sys.path.insert(0, "<skill folder>/scripts")
from material import surface, cut, scene, uri
glaze = surface("#3E6B73", 700, 900, "glaze", seed=8)                   # also "cloth" (with folds=), "paper", "wood"
vase = cut(glaze, [(.32,0),(.68,0),(.62,.18),(.88,.55),(.72,1),(.28,1),(.12,.55),(.38,.18)], bow=-.03)    # sides curve out
shelf = cut(surface("#8A6B4C", 900, 40, "wood"))
shot = scene(900, 900, "#E9EAE8", (shelf, .05, .68, .9), (vase, .28, .18, .46))    # (picture, x, y, width) as fractions
img = f'<img alt="Blue-green vase on a shelf" src="{uri(shot, 760)}">'
```

   Get the outline right before the texture: what makes it recognisable (the jug's spout and handle, the lamp's shade)? Draw extra parts with Pillow's ImageDraw. One light, one ground and one scale across all of them.
4. **No picture, large type.** Better than an icon.

Never invent a photo's content, a maker, a place or a quote. Say in your answer which pictures are drawings or were made from a description.

## A launch page

- **Open on the product**, wide, with the name and one plain sentence over its calmest part. No label above the headline, and no second button unless there are two things to do.
- Colours: the product's own two to four, on the ground that flatters it.
- Type: one family with some character that computers already have (`Optima, Candara, "Gill Sans", system-ui, sans-serif`, or `Charter, "Bitstream Charter", Cambria, serif`). Five sizes: about 96, 40, 22, 17 and 13.
- The range: let one item take two columns. Name, price and choices under each picture, no boxes around them.
- Then the facts this reader needs (what it costs, how to get it, how long it takes) in one plain table.
- One ask, with a real address or name if they gave one. Otherwise a clearly marked place for it, and say so in your answer.
- It has to work at phone width: one column under 760 px.

## An HTML email

Email programs drop most modern CSS, so build it differently:

- One centred table, 600 px wide, nested tables for columns, all styles inline. No flex, grid, `<style>` tricks or script.
- System fonts. Text at 16 px or more.
- **Gmail doesn't show `data:` pictures.** Use them for the preview, tell the person the pictures must be uploaded in their email tool, and make the email work without them: real `alt` text, a coloured cell where a picture would be, prices and names as text.
- Buttons are table cells with a background colour, at least 44 px high.
- First line of hidden preview text: the offer, in under 90 characters.
- An address and an unsubscribe place, left for their tool to fill (say so).
- One idea, 3 to 5 products, one main link.

## Check

`check.py` works on these too, but it can't measure the layout of a page you wrote by hand: it checks that the file is safe and readable, then counts tells. `preview.py` draws a plain HTML and CSS page, and says so when it can't (scripts, background pictures, an email's tables). Then read your markup top to bottom as the reader would meet it: what's first, what's largest, what repeats. Equal product cards are fine when the products are equal: pass `--keep identical-cards` if it objects.
