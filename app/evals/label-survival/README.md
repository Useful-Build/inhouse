# Label survival

When an image model edits a product's photo, or places the product in a scene, does its label come back as it was: the
words, the logo, the colours, the shape? Run it on demand, to choose the default model and to check the images skill's
model table.

## What it asks for

- **Products:** six invented ones (`products.json`), each with a brand, a name, small print and a logo. `fixtures/` holds each
  one's photo and mask, and `draw.py`, which draws them.
- **Jobs:** a new background, a lifestyle scene, a new angle, three products together, and a new background with a `mask`
  (FLUX only). That's 20 pictures a model, and 26 on FLUX.
- **Models:** every one in `server/model/image-models.ts` that takes a photo, at its usual setting and at one higher where it
  has one. A model added there is in the next run. Requests are the product's own, built by the same code.

## How a picture is judged

- **Words:** Apple's Vision reads the picture, with spelling correction off, and each line of the label has to come back letter
  for letter (`read.swift`, `score.ts`). Capitals, spaces and punctuation don't count.
- **Logo, colours and shape:** a clean `claude -p` session (Opus 5.6, high effort) compares the photo and the picture. It isn't
  told which is which or what the label says, and it judges each pair twice, sides swapped (`judge.ts`).
- **Survived** means every line exact, and the same logo, colours and shape in both orders.
- **Reported, not counted:** how far the label's colour moved (ΔE, which new light moves too), and the pictures where the reader
  and the judge disagree on the words. Look at those yourself: a reader can misread a good label.

## Running it

From `app/`:

```
# A dry run: no model, no cost, any machine. `--script breaks` must fail every label.
node evals/label-survival/run.ts --target fake --out <dir> [--script keeps|breaks]

# The plan and its price. Sends nothing, and checks that the reader can read every product's own label. Needs a Mac.
node evals/label-survival/run.ts --target openrouter

# The real run. Needs Wasim's OK on the budget, a Mac, and `claude` signed in.
node evals/label-survival/run.ts --target openrouter --paid --budget 16 --key-file <file> --out evals/results/<YYYY-MM-DD>-label-survival
```

`--models`, `--cases` and `--reps` narrow or repeat a run; a wrong name lists the right ones. `--key-file` is a file outside
the repo that holds an OpenRouter key and nothing else.

**Cost:** 206 pictures, at most $15.04 on OpenRouter (prices of 2026-12-30). That's the ceiling the product itself holds for each
picture, so the bill should be lower. The judge's 412 sessions run on the signed-in seat and aren't billed: about $54 at list
price, from the $0.13 a session the design judge came to on 2026-12-29.

**The budget is a hard stop.** A plan that could cost more is refused before anything is sent. A request that got no answer counts
at its ceiling, and none is sent twice. The judge isn't in the budget.

**A run that stops** (the seat's limit, a closed laptop) goes on where it was: run the same command again. A model that fails three
times in a row is given up, and the report says why. OpenRouter serves Muse in some regions only, so from others it's refused,
which is free.

## Results

`evals/results/<date>-label-survival/` gets `README.md` (a table by model, one by job, and what changed on each lost label),
`report.json`, `run.json` (every prompt), `made.jsonl`, `graded.jsonl` and `small/` (a small copy of every picture). Commit all
of it. The full pictures stay in `pictures/`, which git ignores: they're too large for the repo. Then add the write-up beside
the folder, `evals/results/<date>-label-survival.md`: the question, what ran, the cost, the numbers, the conclusion and what
changed because of it.

**What it can't tell you:** the products are drawings of simple packs, not photos, and 20 pictures a model only shows large
gaps. Use `--reps` before acting on a small one.
