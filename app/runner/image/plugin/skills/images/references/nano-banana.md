# Nano Banana 3 (`google/nano-banana-3`)

The careful editor. In one test it left the untouched part of a photo almost identical. It costs the most: about 4 cents at `1K`, 6 at `2K` and 12 at `4K`, so every run on it is a dear run.

## How to write for it

- **A photographer's brief in full sentences:** kind of shot, subject, setting, light and what the light is for, camera angle, what's in focus. Lens words are welcome beside the result you want: "a macro close-up, only the stitching sharp".
- **Say what the picture is for.** It uses that.
- **Describe the product even when it's attached.** "The amber glass bottle with a ribbed black cap and a cream label reading 'ULLANBY'" holds better than "the bottle". The same goes for a logo that has to survive an edit.
- **Say what is there, not what isn't.** "An empty, bare counter", not "no clutter". One short exclusion at the end is fine.
- **End every edit with a keep sentence** that names things: "Keep the kettle, its logo, the camera angle, the crop and everything else exactly the same."
- For a complicated scene, give steps: first the background, then the surface, then the product.

## Settings

- **References:** up to 14, called "the first image", "the second image". Up to about 10 objects hold well.
- **`aspect`:** 1:1, 5:4, 4:5, 4:3, 3:4, 3:2, 2:3, 16:9, 9:16, 21:9, 4:1, 1:4. Leave it out for an edit, and the picture takes the one nearest to the photo's shape.
- **`resolution`:** leave it out to deliver: it's then the size an Admin chose. Name one for a reason: `1K` to prove the prompt, `2K` or `4K` for print, a very large screen or a crop. A larger run is a new picture, not the small one enlarged: check it again.
- **`background: transparent`:** describe only the object, or write "isolated on a transparent background". **Never write "checkerboard", "white background" or "solid background"**, even after "no": it paints squares or leaves a fringe. That makes a GPT Image cut-out prompt wrong here. For glass, say it: "clear glass, semi-transparent in the alpha channel". For a real product, use `remove_background` instead.

## Weak spots

- It can redraw one small part while the rest looks perfect. In a test it changed a pump collar. Compare closures, seams and buttons one at a time, or put the real pixels back with `keep.py restore`.
- Long or dense text. Settle the words first, keep them short, or use GPT Image at `high`.
- One change per request. For a second, send the result back and repeat the keep sentence.

## Four worked examples

Ullanby is made up. Copy the reasoning, not the scenes.

### One change, then restore: "lovely photo, but lose the charger cable"

Decided: one small change next to the radio, and nothing a mask describes better than words. The radio must keep its place, so that `keep.py restore` can put its real pixels back afterwards.

`model: google/nano-banana-3, resolution: 1K, references: [radio photo]`

> Remove the white charger cable lying on the shelf to the right of the radio, and fill the space with the same pale birch shelf, its grain running on unbroken. Keep the small cream radio with its round brass dial and the "ULLANBY" badge under the speaker grille, its position and size in the frame, the window light from the left, the camera angle, the crop and everything else exactly the same.

### On-model: "show the cardigan on someone"

Decided: this brand's customers are mostly over 50, so the person is too. Length and buttons are what shoppers get wrong, so they're described and then counted. Proved at `1K` first, then made once at `2K`.

`model: google/nano-banana-3, aspect: 4:5, resolution: 2K, references: [flat front, button close-up, knit close-up]`

> A three-quarter length photograph for a knitwear product page. A woman in her late fifties with short grey hair and a relaxed, upright stance looks out of a window to her right, one hand resting on the sill. She wears the rust-coloured wool cardigan from the first image over a plain white T-shirt: V-neck, five round horn buttons with the lowest one undone, two patch pockets, hem at the top of the hip, sleeves ending at the wrist bone. The second image shows the buttons and the third shows the knit, a fine vertical rib. The fabric pulls slightly at the closed buttons and folds at the elbow. Overcast window light from the right models the rib without hiding the front. Camera at chest height, the whole cardigan in frame and sharp, a bare plaster wall behind her falling soft.

### Phone photo to product photo: "can you make this look professional?"

Decided: a shop photo is evidence, so the first offer is the lamp's own pixels: a cut-out placed on a pale ground. The person says the flat yellow light is the problem, and only an edit changes light. Relighting redraws the lamp, so it's proved at `1K`, every part is compared with the photo, and the answer says plainly that the lamp was redrawn and what to compare.

`model: google/nano-banana-3, resolution: 1K, references: [phone photo]`

> Turn this phone photo into a clean product photograph for an online shop. Replace the desk and everything on it with a seamless, very light warm grey sweep that curves up behind the lamp. Relight it with one large soft light from the upper left and a gentle fill on the right, so the dome shows a smooth gradient and the lamp stands on a soft contact shadow. Keep the brass table lamp exactly as it is: the domed shade, the thin straight stem, the round base, the fabric cable leaving the base at the back, the satin finish, its proportions and the angle it's seen from.

### Many products in one scene: "everything in the travel pouch, laid out"

Decided: this shows what's included, so the count has to be right and nothing extra may appear. Five real products, each with its own photo, which this model holds best and takes cheaply. The overhead words stop the tilt.

`model: google/nano-banana-3, aspect: 1:1, resolution: 1K, references: [pouch, toothbrush, tin, comb, bottle]`

> A product page photograph showing what's in a travel pouch, shot from directly overhead with the camera parallel to the surface. Exactly five objects lie on pale grey felt, every edge parallel or at a right angle, with about two fingers of space between them. The open navy pouch from the first image is on the left, as tall as the whole group. The toothbrush from the second image lies vertical beside it. The round soap tin from the third image is at the top right, and the comb from the fourth image lies horizontal under it. The small amber bottle from the fifth image lies flat at the bottom right, label up, reading "ULLANBY". Soft light from the top leaves one short shadow under each object. Each object keeps its own shape, colour and size next to the others. The felt around them is bare.
