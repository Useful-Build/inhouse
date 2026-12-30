# Muse Image 2.0 (`meta/muse-image-2.0`)

The best quality for its price in everyday scenes, social posts, heroes, drafts from several references and short headlines. About 1 cent a picture at any shape, 3:1 and 4:1 included, up to about 2.4 megapixels, with up to 10 references at no extra cost. No mask, no transparent background and no `4K` for print. A thin prompt can bring props or logos nobody asked for.

## How to write for it

- **Connected sentences, like describing a photo to someone.** A loose order that works: the shot, the scene, the physical evidence, a little context, the finish.
- **Describe what the light does, not the camera.** "The far wall falls soft and the label stays crisp" works. "85mm f/1.4, ISO 100" doesn't. Neither do "make it realistic", added grain or long skin descriptions.
- **Physical evidence makes it real.** What touches what, how weight is held, what the metal reflects, where a cloth creases.
- **Exposure before texture.** Say where highlights lose detail and shadows close up, then mention texture you'd see from that distance. Not everything should be equally sharp.
- **It can't look things up.** Put facts in the prompt, and attach a picture of anything that must look right.

## Settings

- **References:** up to 10, named `@Image1`, `@Image2` (capital I, no space). Say what to take from each: "Use the two-colour ink and rough paper of @Image2." Use each tag once, then call it "the bottle": a repeated tag may count towards the 10.
- **`aspect`:** 1:1, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 16:9, 9:16, 2:1, 1:2, 21:9, 3:1, 4:1, 1:4. Muse picks the pixels: 16:9 is 2048x1152, and the others are about as large.
- **`count`:** up to 10 in one call.
- **Edits:** leave `aspect` out for the shape nearest to the first reference's, and say "keep the framing". For a new picture made from references, set `aspect`, or it takes that shape too. Each call starts fresh, so pass the picture you're editing every time.
- It takes no `quality`, `resolution`, `background` or `mask`. Files come back as JPEG.

## Weak spots

- With several references it can rearrange or redraw them. Use as few as the job needs, and check the product against the photo.
- Small text. Keep baked-in words short and read them back. For several lines, use GPT Image.
- Exact colour. Give a name and a hex on a named object ("the wall is sage green, #8A9A7B") and expect close, not equal. A colour that must be exact goes in the page's own styles, not the picture.
- It refuses famous people, politicians and studio characters. Those are out by this skill's rules anyway.

## Four worked examples

Ullanby is made up. Copy the reasoning, not the scenes.

### Lifestyle: "a photo of our tea tin for Instagram"

Decided: loud orange tin, so a quiet scene. People drink this tea on night shifts, so not a sunny kitchen.

`model: meta/muse-image-2.0, aspect: 4:5, count: 3, references: [tin photo, label close-up]`

> A close photograph for an Instagram post. The square orange tea tin from @Image1 stands on the steel worktop of a hospital staff kitchen at night, its lid leaning against its side and a paper cup of tea steaming next to it. Use @Image2 only for the label, which reads "ULLANBY" and "Night Shift Tea". One strip light under the cupboard lights the tin from above and runs a dull orange reflection across the brushed steel. The room behind falls into blue-black, with only the edge of a window visible. Camera level with the label, tin filling a third of the frame. The tin is 11 cm tall, a little higher than the cup.

### Landing hero: "a wide picture for the backpack launch, headline goes on the left"

Decided: the words need calm, even tone, so the empty part is a real thing. The headline is live text on the page.

`model: meta/muse-image-2.0, aspect: 21:9, count: 3, references: [backpack front, backpack side]`

> A wide photograph for the top of a web page. In the right third, the moss green backpack from @Image1 sits upright on a wet slatted ferry bench, its weight pressing the bottom flat and one strap hanging over the edge. @Image2 shows its side pocket and buckle. The left half is fog over still water, one smooth pale grey with no horizon, boats or birds. Early light comes through the fog from behind the bench, so the bag's edges are bright and its front stays readable. Small drops sit on the waxed fabric. Seen from standing height, a few steps away.

### Social post with a headline: "announce that the blue lunch box is back on Friday"

Decided: the words are the picture, so they're baked in, once and short. The lunch box holds the idea.

`model: meta/muse-image-2.0, aspect: 1:1, count: 3, references: [lunch box photo]`

> A square poster photographed from directly overhead. The cobalt blue steel lunch box from @Image1 sits low and right of centre on a sheet of tomato red paper, casting one short hard shadow down and to the left. A few breadcrumbs lie on the paper beside it. Across the top, in heavy, tight black sans serif letters printed on the paper, the words "Back on Friday" appear once, on one line. There is no other lettering. The paper's grain shows faintly near the shadow and the red stays flat and even everywhere else.

### An empty scene for `keep.py place`: "our watering can in a potting shed, and it has to be exactly ours"

Decided: the real can goes in afterwards, so the scene is drawn without it. The packshot was taken from just above the spout with light from the left, so the scene matches both.

`model: meta/muse-image-2.0, aspect: 4:5, count: 1`

> A photograph of a potting bench with nothing standing on its near half. Worn grey planks fill the lower half of the frame and run back to a wall of whitewashed brick, in focus from front to back. In the right third the bench is bare and swept. A stack of small terracotta pots sits at the far left edge, half out of frame. Soft daylight from a window on the left, with gentle shadows falling to the right. Seen from just above the height of a watering can standing on the bench, an arm's length away.
