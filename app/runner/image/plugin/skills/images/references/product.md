# Keeping the real product

The five ways in SKILL.md, in detail. `keep.py -h` lists every command.

`references`, `mask` and `images` take file ids, or the `outputs/` path of a picture you wrote in this answer. `keep.py` takes paths: an attachment and every result are in `inputs/` (bring a Library file in with `library_get`). Results come back at the path the tool's answer names.

## The photo, before anything else

Run `keep.py upright PHOTO outputs/photo.jpg` on the person's photo. Phones store many photos turned, with a note to show them upright, and in a wider colour space than the web's. The tools here read neither, so a mask wouldn't fit and colours would shift. If the photo needs it, the command writes a copy: use that copy in place of the photo in every later step. If not, it says so and writes nothing.

## The cut-out

`remove_background` takes 1 to 10 pictures in one call, about 1 cent each, and returns each as a transparent picture: the photo's own pixels, with the background gone. Open it before you build on it:

- **Gaps and thin parts.** The inside of a handle, straps, cables, a pump's spout. A missed gap carries the old background into every picture after.
- **Cut off by the photo's frame.** A product that touches the edge can't stand free in a new scene. `keep.py` warns. Ask for a photo that shows all of it.
- **See-through parts.** Glass, liquid and mesh keep the old background's colour inside them, and a mask doesn't lock them. `keep.py` warns. Use way 4, and say what you couldn't keep exact.

## The commands

| You want | Run |
|---|---|
| The product on pure white, filling 86% of the frame | `keep.py place CUT 2000x2000 outputs/tin-white.png --at .5 .93 --fit .86` |
| A cut-out trimmed to the product, for a page or a slide | `keep.py trim CUT outputs/tin-cutout.png` |
| The product in a scene you generated | `keep.py place CUT inputs/scene.jpg outputs/tin-kitchen.jpg --at .7 .86 --fit .5 --shadow .35` |
| A mask for the photo itself: same framing, new surroundings | `keep.py mask CUT outputs/mask.png --like PHOTO` |
| A new framing: the product on a plain ground, and its mask | `keep.py place CUT 1152x1440:#808080 outputs/canvas.png --at .62 .88 --fit .55 --mask outputs/mask.png` |
| To know a masked edit kept every part of the product, when it came back at its first reference's exact size | `keep.py kept FIRST_REFERENCE RESULT outputs/mask.png` |
| The real product back over an edit of its photo | `keep.py restore CUT EDIT outputs/tin-stone.jpg` |
| What eyes can't tell: transparency, pure white, fill, the AI label | `keep.py facts PICTURE` |

`--at` is the product's centre across and its base down, as fractions of the frame. `--fit` is its share of the frame. A command that can't trust its result stops and says why. Don't work round a stop: do what it says.

**The AI label.** A cut-out of something a model drew keeps its label through `trim` and `place`. In a made scene the file is labelled a composite. A note that no label was found is right for a real photo. For an object a model drew, add `--label generated`.

## Way 2: place it in a generated scene

The empty scene has to match the photo, or the product looks stuck on. Read three things off the photo and put them in the prompt: camera height ("level with the middle of a bottle that isn't there"), light direction and softness, and how far back the surface goes. Ask for "an empty stretch of worktop in the right third, in focus, nothing on it". Don't mention the product, or you'll get one. `count: 1`.

Open the result and look at the outline and the base:

- It floats: add `--shadow .35`. That draws one plain contact shadow and nothing more.
- A glossy surface, hard side light or a reflection is needed: that's way 3. A drawn shadow can't do it.
- Never run the finished composite through a model "to blend it". That redraws the product you just protected.

## Way 3: lock it with a FLUX mask

Black in the mask is kept as it is in the first reference, and white is painted. `keep.py` puts the black a little inside the product's outline, so the model paints the edge and joins it to the scene.

1. **Choose the framing.** The photo itself (`keep.py mask`) when its crop and shape suit the job. A plain ground (`keep.py place … --mask`) when you need another shape, more room or the product elsewhere: then `outputs/canvas.png` is the first reference.
2. **Mind the size.** A masked edit is billed by the first reference's size: about 1.5 cents at 1 megapixel, 2.5 at 2, 4 at 4, 7 at 8, 9 at 12 and 11 at 16. `keep.py` prints the megapixels. A ground of 1152x1440 costs about 2.5 cents and is enough for the web. 1600x2000 costs 4. For a 12 megapixel phone photo, use a ground instead of the photo.
3. **Call FLUX** with that picture first in `references`, `mask: "outputs/mask.png"` and no `aspect`. A mask leaves room for 9 references, not 10. The mask is never saved as one of your files.
4. **Write the scene, not the product.** Say what the base stands on, where the light comes from (the direction the product is already lit from) and what the shadow does. End with what stays: "Keep the tin in image 1 unchanged." Worked examples: [flux.md](flux.md).
5. **Put the real pixels back.** FLUX returns the picture at the nearest size it makes, so the locked product is a resized copy. `keep.py restore` (after `mask`) lays the photo's own pixels over it, and stops if the product moved or was redrawn. After a plain ground, run the same `place` command onto the result instead of the ground, without `--mask`. When the result has the first reference's exact size, `keep.py kept` compares the locked pixels one tile at a time: with a PNG nothing may differ, with a JPEG it judges brightness only. Then look at the outline yourself: a mask stops the model changing the product, not adding to it. Watch for a second cap, a longer neck, a handle that grew or a shadow so dense it reads as part of the product. This is untested on real results, so look every time.
6. **Nothing to tidy.** A picture you passed to a tool by its `outputs/` path (the ground, the mask, an upright copy) is a working file: the person doesn't get it. One you made and never passed is theirs, so delete it if they don't need it. To hand over a picture you also passed, name it with `show_images`, along with every other result.

If `kept` stops on sizes, that's expected. If it or `restore` stops for any other reason, the lock didn't hold: edit again from the photo, or say so.

## Way 4: edit the photo, then restore

For a change inside the photo that no mask describes: a lid taken off, an object removed from in front of the product, a see-through product on a new background. Nano Banana leaves the rest most alone ([nano-banana.md](nano-banana.md)). Leave `aspect` out, and say the product keeps its position and size.

When the product itself wasn't meant to change, `keep.py restore` looks for every stretch of its outline in the edit and pastes the real pixels over it. It stops if the model moved it far, changed the crop, or drew any part of it somewhere else: a product about 1% larger, or a cap drawn wider. It also stops where the background has the product's own tone, because there it can't tell. After a stop, edit again from the photo, not from the edit. After a pass, look along the outline: anything the model drew wider than the real product still shows.

Don't restore what the edit was meant to change, or a see-through product: check those by eye, with `keep.py side` for the label.

## Way 5: generate from references

For atmosphere, when no real pixels can serve: a new angle, a hand, a person wearing it, the product small in a wide scene.

- Send the real photo and a straight-on label close-up, and a side view if the new angle shows the side.
- Describe the features that make it this product, even though it's attached.
- On FLUX or Muse, make 3 and keep the most accurate one. Tell the person what to compare with the real product.
