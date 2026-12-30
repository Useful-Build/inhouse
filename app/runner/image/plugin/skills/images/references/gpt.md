# GPT Image (`openai/gpt-image-2.6-flare`, `openai/gpt-image-2.6-sunburst`, `openai/gpt-image-2.5-sunburst`)

Strongest at dense text, layouts of many parts and explicit exclusions. Written for in the same way, they differ in speed and price:

- **2.6 Flare** for speed: 7 to 15 seconds, up to about 40 at `max`.
- **2.6 Sunburst** for complex layouts and fine detail: 30 seconds to over 2 minutes.
- **2.5 Sunburst** for cheap runs at `low` and `medium` (0.6 and 1.3 cents, against 2 and 4), and steady edits over several rounds. About as slow as 2.6 Sunburst.

From `high` up all three cost the same (5, 9 and 21 cents), and 3:2 and 2:3 cost about a fifth less than a square. Each reference can add up to 5 cents, so don't send many product photos here.

## How to write for it

- **Say what it is and what it's for, then the picture.** For anything with several parts, use short labelled sections (Scene, Product, Text, Layout, Constraints). For a simple picture, plain sentences.
- **Say "a real photograph"** when you want one.
- **Exclusions work here.** "No extra text, no other logos, no props." These are the only models here whose maker recommends a list like that.
- **Text:** quote it, place it, describe the letters, say "exactly once". Spell an unusual name letter by letter: "ULLANBY (U-L-L-A-N-B-Y)".
- **Layouts** want a specification, not a mood: how many, where, how large next to each other.

## Settings

- **References:** up to 16, but send only what the picture needs: each one costs. For a scene of many real products, use Nano Banana. List them by number and job: "Image 1: the product. Image 2: the background. Image 3: the typeface only."
- **`aspect`:** only 1:1 (1024x1024), 3:2 (1536x1024) and 2:3 (1024x1536). For another shape, compose inside one of these and crop with `keep.py resize`, or use FLUX. An edit comes back square unless you set `aspect`, so these are the wrong models for editing a photo of any other shape.
- **`quality`:** leave it out for a finished picture: it's then made at the quality an Admin chose. `low` to try a layout. Go higher only when small print or texture is rough at the size it'll be seen, and leave the prompt alone when you do.
- **`background: transparent`:** set it *and* ask for one isolated subject with a clean edge. Repeat it in every later edit. Then run `keep.py facts`: a file can carry a transparency channel and still be solid. On 2.5 Sunburst check the edges too: it did badly in one test.

## Weak spots

- **It redraws real products.** In a hard test of about 5,700 requests it kept the product right about a third of the time. An older version once kept every word while making a bottle wider, so check the shape, not only the text. To cut a real product out, use `remove_background`, which keeps the real pixels.
- Recurring characters and brand elements drift between pictures.
- It can move things you didn't mention. In an edit, list what stays: shape, label, layout, light, angle, colours, nearby objects.
- Sunburst at `xhigh` or `max` can take 4 minutes, and one call makes 5 pictures at most.

## Three worked examples

Ullanby is made up. Copy the reasoning, not the scenes.

### A made object on transparent: "a paper plane made from our wrapping paper, to float over the header"

Decided: it's a made object, not the product for sale, so drawing it is fine. It sits on a coloured page, so no shadow.

`model: openai/gpt-image-2.6-flare, aspect: 3:2, background: transparent, references: [pattern scan]`

> One folded paper plane, isolated on a fully transparent background, as a real photograph.
> Image 1 is the paper's pattern: small navy pears on butter yellow. Use the pattern and its colours, and let it bend and break at each fold.
> The plane points up and to the right, seen slightly from below, with crisp creases and one wing a little lower than the other. Soft even light.
> The whole plane is inside the frame with a clean edge all round. No shadow, no backdrop, no checkerboard, no text, no other objects.

### Ad that is all words: "a feed ad for our repair service, three reasons"

Decided: no product is in it, so there's nothing to redraw and no references to pay for. The layout is tried once at `low` (2 cents), then made once at `high` for the small lines. The reasons are the person's own words. The feed wants 4:5 and this model has none, so it's composed in 2:3 with the top and bottom kept plain, then cropped: `keep.py resize … 1024x1280`.

`model: openai/gpt-image-2.6-flare, aspect: 2:3, quality: low` (then `high`)

> A feed ad for a repair service, as a printed poster photographed flat.
>
> Background: heavy navy cotton canvas filling the frame, with one line of thick cream running stitch crossing it from left to right a little below the middle. Soft light from the top left. The top tenth and the bottom tenth are bare canvas.
> Text, in cream, each line exactly once:
> - Large bold sans serif, upper left, on two lines: "Mended," then "not replaced."
> - Under the stitch, three short lines in a small plain sans serif, left aligned: "Zips, seams and straps." "Back to you in a week." "Free for as long as you own it."
> - Small capitals, bottom left: "ULLANBY" (U-L-L-A-N-B-Y)
> Constraints: no other text, no logo mark, no product, no hands, no tools.

### A card full of words: "a brewing guide card we can photograph into the unboxing post"

Decided: the words are the whole picture, and there are a lot of them, so sections, `high` and no references. Every line comes from the person's own guide. No numbers they haven't given.

`model: openai/gpt-image-2.6-flare, aspect: 2:3, quality: high`

> A printed card lying flat, photographed from directly overhead, for a tea brand's unboxing post.
>
> Card: thick cream paper with a slightly rough surface and one rounded corner at the top right, filling most of the frame, on a dark slate table. Soft daylight from the left, a thin shadow along the card's right and bottom edges.
> Text, printed in dark green ink, each line exactly once, in this order from the top:
> - Small capitals, centred: "ULLANBY" (U-L-L-A-N-B-Y)
> - Large serif headline, centred: "How to brew Night Shift"
> - Three numbered lines, left aligned, in a plain sans serif: "1. One heaped spoon per cup." "2. Water just off the boil." "3. Four minutes, lid on."
> - Small italic line at the bottom, centred: "Milk if you must."
> Constraints: no other text, no logo mark, no illustration, no cup, no border.
