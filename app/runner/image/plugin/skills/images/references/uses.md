# Uses, sets and platform rules

The shots with the worst traps (white packshot, flat lay, on a person, ghost mannequin, in the hand, close detail, glass) are in SKILL.md section 5. These are the rest.

## By use

| Use | What makes it work | What goes wrong |
|---|---|---|
| **Lifestyle** | One believable moment, seconds before or after someone used it. Two or three props that explain the use | A showroom nobody lives in. Props that look included in the box |
| **Colour variants** | Edit the real photo of one colour, and send a photo of the real swatch. Say it's a preview until they've compared it | Presenting a guessed colour as the real one |
| **Social post** | One idea you get in a second. A tight crop and one strong colour contrast. It competes with friends' photos, so it can look less like an ad | Tiny product, three messages |
| **Landing hero** | Calm where the type goes, contrast on the product's side. Make a second, tall picture for phones | Type over detail. A wide picture cropped to a sliver |
| **Banner** | Say what fills the width. Product about as tall as two thirds of the strip. FLUX stops at 21:9, Nano Banana makes 4:1, Muse 3:1 and 4:1 | A stretched scene, a repeated product |
| **Slide picture** | It says what the slide says, or it isn't there. One subject, the slide's own colours, a quiet side for the words. A trimmed cut-out (`keep.py trim`) often beats a scene | Decoration: handshakes, light bulbs, people at laptops |

**Space for words.** Give the subject a third, and give the rest a real, plain material: a wall in shade, fog, a cloth, tabletop. Say it's even in tone, and whether dark or light type will sit there. To check, squint: the empty part should read as one tone.

## Light by material

| Product | Ask for |
|---|---|
| Matte (card, ceramic, cloth) | One soft light from the side, so the texture shows |
| Clear glass | A bright background behind it and dark lines along its edges |
| Liquid | Light from behind, so it glows. From the front it looks muddy |
| Metal, chrome | Broad white reflections fading smoothly, with a dark line to draw the edge |
| Gloss black | Long soft highlights down both edges, on a background a little lighter than the product |

This is for pictures a model lights. A cut-out keeps the light of its photo: match the scene to it instead.

## Sets that match

1. Write one **style block**: light, surface, background colour, camera height, how much of the frame the product fills, colour mood. Four lines at most.
2. Make one picture and check it. If the set is larger than about six, show it to the person before you go on.
3. For the rest, paste the block **word for word** and change only the product and the scene line. Reworded blocks drift.
4. Send the real photo of each product first, and the approved picture second: "Use image 2 only for its light, surface and framing."
5. Keep the same model, `aspect` and settings. Then open them together and look for the odd one out.

A style block (Ullanby is made up):

> Soft window light from the left with a gentle shadow to the right. Surface: dark green linoleum, slightly worn. Wall: chalky pale pink, #EBD3CB, out of focus. Camera a little above the product, which fills half the frame's height. Muted colour, no pure white and no pure black.

The exact product on white across a whole catalogue isn't a job for an image model. One `remove_background` call takes 10 photos: run `keep.py place` with the same numbers on every cut-out.

## Platform rules

Checked December 2026. Rules change, so for a paid campaign suggest a look at the platform's own page. No model takes exact pixels: pick the `aspect`, and where a rule names pixels, finish with `keep.py resize`, which keeps the AI label.

| Placement | Ask for | Rules that change the picture |
|---|---|---|
| Amazon main image | A cut-out, then `keep.py place CUT 2000x2000 … --at .5 .93 --fit .86` | A real photo of the actual product, never a generated one. Pure white (255), product fills about 85%, all of it in frame, once. No text, props or badges. Adult clothing: on a standing model, no mannequin |
| Shopify product | 1:1. FLUX gives about 1024 px, Nano Banana at `2K` about 2048 | One shape across the whole catalogue |
| Google Shopping | 1:1 on Nano Banana at `2K` (about 2048 px, over the 1500 advised; FLUX gives about 1024) | Product fills 75 to 90%. No promotional text, watermark or border. The AI label must stay in the file |
| Google Performance Max | 1:1, 4:5, and 2:1 resized to 1200x628 | Three pictures, each composed for its shape. Key content in the middle 80%. At least one per shape without overlaid text. 5 MB at most, so save as .jpg |
| Google Search image assets | 1:1, and 2:1 resized to 1200x628 | No text or logo laid over it, no collage, no large empty area |
| Meta feed | 4:5 | The ad's own text carries the offer |
| Instagram Stories | 9:16 | Nothing important in the top 14%, bottom 35% or outer 6% of each side |

## When a rule about truth applies

Raise it in one line, only when it's relevant. This isn't legal advice.

- **Generated people in ads:** New York requires a clear notice, and Amazon wants the keyword `contains-synthetic-performer` in the file. A visible hand can count. Nothing here can write that keyword, so tell the person it's needed.
- **Realistic generated pictures in the EU:** rules on telling viewers have applied since August 2026. The label inside the file may not be enough.
- **Results and quantities:** a picture is a claim. If skin looks clearer, a portion looks bigger or an accessory looks included, it needs to be true.
- **Comparisons:** leave the other brand out of the picture and make the point in words.
