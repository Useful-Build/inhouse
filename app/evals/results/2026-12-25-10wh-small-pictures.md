# The Library draws small pictures, not the originals (2026-12-25)

## Question

A Library row draws a picture at 36 px and a gallery tile at up to 360 px, both from the original file. Downloads are `no-store`, so every visit fetches them all again. How much does a small copy save, what does making it cost, and what happens when it can't be made?

## What ran

`2026-12-25-10wh-small-pictures/measure.mjs`: the real API (Origin, access, routes, D1, R2) in workerd on a laptop, with sign-in stubbed. Before draws `src`, which is what main draws. After draws `small ?? src`, on Cloudflare's **offline stand-in** for the Images binding (sharp, inside miniflare). So the byte sizes and times of the small copies come from the stand-in; requests, R2 operations and transform counts come from our own code. 5 runs a side, alternating; bytes and counts were the same in every run.

The pictures are invented (`make-pictures.mjs`): eight PNG and JPEG files of 0.1 to 16.5 MB, repeated. That mix is an assumption, not a brand's real one. The file's head says how to run it. Raw lines: `results.jsonl`, `pictures.jsonl`.

## Numbers

| Pictures | Visit | MB, before → after | R2 reads | R2 writes | Transforms |
|---|---|---|---|---|---|
| 10 | first | 38.8 → 0.52 (75x) | 10 → 18 | 0 → 8 | 0 → 8 |
| 10 | second | 38.8 → 0.52 (75x) | 10 → 10 | 0 | 0 |
| **40** | first | **192.3 → 2.0 (96x)** | 40 → 75 | 0 → 35 | 0 → 35 |
| **40** | second | **192.3 → 2.0 (96x)** | 40 → 40 | 0 | 0 |
| 100 | first | 465.2 → 5.0 (93x) | 100 → 187 | 0 → 87 | 0 → 87 |
| 100 | second | 465.2 → 5.0 (93x) | 100 → 100 | 0 | 0 |

One picture in eight is under 100 KB and keeps its original. A brand whose pictures are mostly 200 KB saves about 6x, not 96x.

Bad conditions:

| | Result |
|---|---|
| Slow 3G, 40 pictures (computed: 400 ms, 400 kbit/s) | 64 min → 43 s |
| Every transform fails, 40 pictures | the 40 originals, as today; 35 log lines; 110 R2 reads, not 40 |
| Six people open the same 10 new pictures at once | all answered; 46 transforms for 8 pictures, which Cloudflare bills as 8 |
| A read cut off half way, then a new visit | 0 transforms, same bytes |
| An empty Library | nothing asked for |
| A picture deleted while its copy is made | 404, no copy left (`small-picture.test.ts`) |
| Old device | not measured: the browser decodes 960 px pictures in place of up to 5,400 px ones |

## Why 960 px

A tile in a gallery of two or more columns is at most 360 px wide, and a 16:9 photo filling it is drawn 440 px wide: 880 on a 2x screen. 640 px would look soft there. 960 px weighs 31 to 127 KB on these files, against 14 to 40 KB at 640. An invented chart (1600 px PNG, 18 px labels) was compared by eye at tile size: no visible difference, and transparency was kept.

## What it costs

Cloudflare bills a picture and size once a calendar month: 5,000 a month included, then $0.50 per 1,000. Copies are kept, so a picture is normally transformed once ever. Assuming 100 to 400 new pictures a month, a brand stays under a tenth of the included amount; the first scroll through an old Library adds one each, once. 10,000 in a month would cost $2.50. On the Images Free plan the 5,001st fails (error 9422) and shows the original.

## What got worse

- The first view of each picture reads the original, writes the copy and waits for the transform. The slowest of 40 was 1.5 s (1.0 to 2.2) here, on the stand-in; the real service isn't measured.
- R2 holds about 50 KB more per picture.
- A picture that can never be transformed (corrupt, or over 12,000 px a side) is tried again on each view: three R2 reads and a log line, then the original.
- The nightly Library job lists the copies: one R2 list and one D1 query per 1,000, and starts over on each follow-up pass. Past about 10,000 copies that is more R2 calls than the job plans for one store (12); it needs a kept cursor before a brand gets there.

## Limiter

After this, D1 and R2 round trips, one each per picture per visit. A browser cache would remove those, but `no-store` is deliberate: no cache should keep chat content.

## Conclusion

Worth shipping. On this mix, 40 pictures cost 2 MB instead of 192 MB, each visit. The real binding's output size, speed and look still need a check on a deployed build.
