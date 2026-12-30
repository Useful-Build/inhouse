# FLUX 3.1 (`black-forest-labs/flux-3.1-image`)

The default unless an Admin picked another, for everyday product scenes and photoreal shots, and for a film or editorial look: its maker supports film and camera names in a prompt. It's also the mask model: the only one of the four that keeps part of a picture as it is. About 1 cent a picture, and 1.5 to 11 with a mask, by the photo's size.

## How to write for it

- **Short is fine.** Its family fills in a short prompt by itself. Write only what you want to control, and put what matters most first.
- **Useful order:** medium and look, subject and action, place, light, framing.
- **Sentences for who holds what and what stands where. Short phrases for style and light.**
- **Film and camera names work, followed by what they look like:** "35mm colour film, soft grain, muted greens, warm highlights".
- **Only things you could point to.** "Beautiful", "iconic" and "premium" do nothing.
- **Say what's there, not what isn't.** "An empty promenade", not "no crowds". The exception is an edit: "Remove the cable from the wall" is fine.
- **Colour:** tie each hex to one named object. "The cushion is #C8553D."

## Settings

- **References:** up to 10, or 9 with a mask, called "image 1", "image 2", always in the same words. **Put the base picture first**: it sets the frame, and a mask is for it. Each needs at least 256 pixels on its shorter side and at most 16.7 megapixels: pass a smaller copy of a larger photo (`keep.py resize`).
- **`mask`:** a black and white PNG the size of image 1. Black is kept, white is painted. Make it with `keep.py` ([product.md](product.md)), pass its `outputs/` path and leave `aspect` out. The result comes back as a PNG in image 1's framing, at the nearest size FLUX makes, not at image 1's exact pixels.
- **`aspect`:** 1:1, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 16:9, 9:16, 2:1, 1:2, 21:9. Nothing wider than 21:9. Without a mask a picture is about 1 megapixel, so it suits a post or a slide, not a full-width hero: for that, use Nano Banana at `2K`, or Muse as a second choice.
- **Edits without a mask:** leave `aspect` out for the shape nearest to image 1's. Three parts: the target (only one thing should fit the description), what it becomes, what stays.
- It takes no `quality`, `resolution` or `background`.

## Weak spots

- **A mask stops it changing the product, not adding to it.** Watch the outline for a second cap, a longer strap or a heavy shadow. How often this happens is untested, so look every time.
- **Under a mask it can't relight the product.** The scene has to take the light the photo already has. Say that light's direction in the prompt.
- It can miss the light you asked for even when the product is right. Put the light early.
- Places, maps and signs: it invents a landmark that looks believable. Attach a photo.
- There's no seed. One result proves little about a wording, so compare two before you change it.

## Three worked examples

Ullanby is made up. Copy the reasoning, not the scenes.

### Masked background: "same jar photo, but somewhere warmer than the studio"

Decided: the label is large, so the jar's pixels stay. The photo's framing is fine, so the mask is for the photo itself (`keep.py mask`). The jar is lit from the upper left, so the new scene is too.

`model: black-forest-labs/flux-3.1-image, references: [jar photo], mask: "outputs/mask.png"`

> Replace everything around the jar with a deep windowsill of worn terracotta tiles in front of a rough ochre plaster wall. Hard afternoon sun from the upper left, the jar's crisp shadow falling right across the tiles, a tight dark line where its base meets them. A few crumbs of dry soil near the wall. Keep the jar in image 1 unchanged.

### Masked scene on a new ground: "a tall story picture with the lamp, and it must be our lamp"

Decided: the packshot is square and the story is 9:16, so the cut-out goes on a plain 1152x2048 ground, low and right of centre (`keep.py place … --mask`), and FLUX builds the room around it. The lamp is switched off in the photo, so the room's light comes from a window.

`model: black-forest-labs/flux-3.1-image, references: ["outputs/canvas.png"], mask: "outputs/mask.png"`

> Image 1 shows a brass table lamp on a plain grey ground. Build a real room around it: the lamp stands on a dark walnut bedside table, its round base flat on the wood with a soft shadow to the right. Behind it, a wall painted deep blue-green, and the edge of an unmade linen bed entering from the left. Cool morning light from a window on the left. The upper third is plain wall in even tone. Keep the lamp unchanged.

### Editorial, no mask: "something moodier for the linen shirt, no model"

Decided: atmosphere, and the shirt has no label to protect. A shirt with nobody in it still needs a person's trace. Film look, few words, light early.

`model: black-forest-labs/flux-3.1-image, aspect: 4:5, count: 3, references: [shirt flat lay]`

> 35mm colour film photograph, soft grain, slightly faded blacks. Late afternoon light through half-closed shutters falls in bars across the washed indigo linen shirt from image 1, which hangs by its collar from the back of a wooden chair, still creased at the elbows. An unmade bed, out of focus, behind. Seen from sitting height, the chair left of centre.
