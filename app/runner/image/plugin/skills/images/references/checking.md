# Checking, fixing and handing over

## What to check

Take the yes or no checks from what usually breaks: the **words** (which, spelled how, how many times), the **shape** (height to width, where the shoulders sit), the **parts** (how many, and the right kind of closure), **colour and finish** on the right part, **contact** (it stands on something, and the shadow agrees with the light), **scale** next to the hand or the cup, and whether the quiet part is really empty. "Is it premium?" isn't a check. Neither is a score out of 10.

## Look

1. **Open it with Read.** Transcribe every word you see before you look at the real label. If you read the label first, you'll see it whether it's there or not.
2. **Compare the detail that matters** at one height. A full picture gets shrunk when you open it, so small print is only checkable in a crop: `keep.py side PHOTO PICTURE $TMPDIR/side.png --a .3 .4 .7 .7 --b .5 .5 .8 .75` (each box is left, top, right, bottom as fractions).
3. **Count parts one at a time**, saying where each is: "button 1 at the collar, button 2...".
4. **Sweep the edges and the background** for what nobody asked for: extra objects, half letters, a second product, a hand with the wrong fingers.
5. **Measure what eyes can't tell.** `keep.py facts` for real transparency, pure white and how full the frame is. `keep.py restore` after every masked edit of a photo, or the same `place` again after one of a plain ground.

You'll miss things: in one test a strong vision model (GPT-4o) caught about half of the faults in edited pictures. When the label or the shape matters, say in your answer what the person should compare.

## Fix

- **Generate again** for colour mood, texture, a dull idea, or a simple scene that came out badly.
- **Edit** for one fault you can point to in a good picture: a count, a wrong object, an empty part that isn't empty. A busy scene repeats its mistake every time you try again, so an edit wins there.
- **Name the fault as the result you want.** "The jar has one cork lid, pushed in level", not "fix the lid".
- **One change per edit.** If two things changed, you don't know which helped.
- **Go back to the best version**, not the latest. Rounds can make a picture worse.
- **Don't reword the same request a third time.** Change the model, the angle or the method.
- **A third change?** Two edits from the original is the limit. Generate again from the original with all three in the prompt.

## When to stop

The limits are in SKILL.md section 6. Three things they don't say:

- **Never pay to see a fault larger.** A fault at `1K` or `low` is still there at `4K` or `high`. Fix it small, then pay once.
- **`4K`, `xhigh`, `max`, and a mask on a photo over 8 megapixels: one picture.** If that one fails, say what you saw and ask before spending again.
- **A refusal ends the round.** Do what its own words say. One for the model's content policy is never reworded and sent again.

## Before you hand it over

- **Pictures from `make_image` and `remove_background` are already saved** and shown under your answer (not shown there when made with `for_file: true`): don't copy them to `outputs/`, not even to give one a better name. They're in `inputs/` during this answer and in `outputs/` from the next.
- **Save to `outputs/` only what `keep.py` made,** under a plain lowercase name (`tea-tin-kitchen.jpg`). Side-by-sides go in `$TMPDIR`. Delete a ground or an upright copy you only passed to a call.
- **Name the results.** If you made more pictures than you're delivering, end with `show_images`: the ones you checked, in the order the person should see them, by `file_id` or by the `outputs/` path of one `keep.py` made. It saves those at once, so finish changing them first. An earlier `keep.py` copy from this answer that you don't name still shows after them: delete it from `outputs/`.
- **The AI label.** `keep.py` carries over the label it finds: a composite for a real product in a made scene, none for a real photo on a plain ground. When it says it found none in a picture a model made, run it again with `--label generated`. A changed file can't keep the maker's signature (C2PA), only the label, so where a shop asks for the untouched file, point to the one `make_image` saved.
- **In a page, deck or PDF,** use a smaller copy so the file stays light: `keep.py resize inputs/hero.jpg outputs/hero-1600.jpg 1600x686`, in the picture's own proportions. A transparent one stays .png. Write real `alt` text: what's shown, not "hero image".
- **Look once more at the size it'll be seen.** Shrink a post to 400 px wide and see if the idea survives.
