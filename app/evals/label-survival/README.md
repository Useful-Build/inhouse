# Label survival

When an image model edits a product's photo, or places the product in a scene, does its label come back as it was: the
words, the logo, the colours, the shape? Run it on demand, to choose the default model and to check the images skill's
model table.

## What it asks for

- **Products:** six invented ones (`products.json`), each with a brand, a name, small print and a logo. `fixtures/` holds each
  one's photo and mask, and `draw.py`, which draws them.
- **Jobs:** a new background, a lifestyle scene, a new angle, three products together, and a new background with a `mask`
  (FLUX only). That's 20 pictures a model, and 26 on FLUX.
- **Models:** every one in `server/model/image-models.ts` that takes a photo and makes one (so not Recraft Vector), at its usual setting and at one higher where it
  has one. A model added there is in the next run. Requests are the product's own, built by the same code.

## How a picture is judged

- **Words:** Apple's Vision reads the picture, with spelling correction off, and each line of the label has to come back letter
  for letter (`read.swift`, `score.ts`). Capitals, spaces and punctuation don't count.
- **Logo, colours and shape:** a clean `claude -p` session (Opus 5.6, high effort) compares the photo and the picture. It isn't
  told which is which or what the label says, and it judges each pair twice, sides swapped (`judge.ts`).
- **Survived** means every line exact, no word the judge saw added or changed, and the same logo, colours and shape in both
  orders.
- **Words disputed:** the reader and the judge tell different stories, or the reader saw words that belong to no label. The report
  lists each one. Look at them yourself: a reader can misread a good label.
- **Reported, not counted:** how far the label's colour moved (ΔE, which new light moves too).
- **Models are compared on the four jobs they share.** Edits with a mask have a table of their own: a mask keeps the product's own
  pixels, so they'd flatter the one model that takes it.

## Running it

From `app/`:

```
# A dry run: no model, no cost, any machine. `--script breaks` must fail every label.
node evals/label-survival/run.ts --target fake --out <dir> [--script keeps|breaks]

# The plan and its price. Sends nothing, and checks that the reader can read every product's own label. Needs a Mac.
node evals/label-survival/run.ts --target openrouter

# The real run. Needs Wasim's OK on the budget, a Mac, and `claude` signed in.
node evals/label-survival/run.ts --target openrouter --paid --budget 16 --key-file <file> --pictures <dir> --out evals/results/<YYYY-MM-DD>-label-survival
```

`--models`, `--cases` and `--reps` narrow or repeat a run; a wrong name lists the right ones. `--key-file` is a file outside
the repo that holds an OpenRouter key and nothing else. `--pictures` is a lasting folder for the full pictures, such as
`~/Pictures/label-survival`; the run makes its own folder in it. One inside a git checkout is refused: git can't hold files this
large, and removing a worktree would take the only originals with it. Keep them: the small copies can't settle a disputed word.

**Cost:** 206 pictures, at most $15.04 on OpenRouter (prices of 2026-12-30). That's the ceiling the product itself holds for each
picture, so the bill should be lower. The judge's 412 sessions run on the signed-in seat and aren't billed: about $54 at list
price, from the $0.13 a session the design judge came to on 2026-12-29.

**The budget:** a plan whose ceilings pass it is refused before anything is sent, and a request that got no answer counts at its
ceiling. The ceilings are partly estimates. If pictures bill above theirs, the run stops asking once the budget can't cover the
next one, but up to 4 requests already out can still end past it. For a limit nothing can pass, set one on the OpenRouter key.
The judge isn't in the budget.

**A request turned away for being one too many** (429) is asked again after a wait, up to 4 times. No other request is sent twice.

**A run that stops isn't finished.** When the credits run out or the key is refused it stops at once; the seat's limit or a closed
laptop stop it too. It exits 2, its `README.md` says `NOT FINISHED` or is missing, and there's no `report.json`. Put the cause right
and run the same command again: it asks only for what's missing and pays for nothing twice. To report without the missing
pictures, add `--finish`. A model refused three times in a row for good is given up and the report says why. OpenRouter serves
Muse in some regions only, so from others it's refused, which is free.

## Results

`evals/results/<date>-label-survival/` gets `README.md` (a table by model, one by job, and what changed on each lost label),
`report.json`, `run.json` (every prompt), `made.jsonl`, `graded.jsonl` and `small/` (a small copy of every picture). Commit all
of it. The full pictures are in `--pictures`. Then add the write-up beside the folder, `evals/results/<date>-label-survival.md`: the question, what ran, the cost, the numbers, the conclusion and what
changed because of it.

**What it can't tell you:** the products are drawings of simple packs, not photos, and 20 pictures a model only shows large
gaps. Use `--reps` before acting on a small one.
