# The certificate step of a cold start: add one certificate, don't walk them all (2026-12-25)

## Question

Every runner container boot adds Cloudflare's intercept certificate to the system trust store with Debian's
`update-ca-certificates`, which goes through every public CA to add that one. Can the entrypoint add it alone and leave
the same store?

## Verdict

Yes. The certificate step starts **9 processes instead of 911** (about 100x fewer) and leaves the same bundle and links.
That should take most of about 0.9 s off a cold start of about 6.5 s. Most people never wait on a cold start, because
one container is kept warm.

## What ran

- **Now, for real:** `ca_wait_ms` in the committed sandbox results (the five files of 2026-12-10 and 2026-12-17 that
  hold it), 25 cold starts: median 951 ms, range 664 to 2,351. It covers the wait for the file and the store update.
- **Before and after:** `2026-12-25-10wh-boot-certificate/bench.sh`: main's entrypoint (`a7b42809a`) and this branch's,
  whole, under dash, on a copy of the trust store made from the image's pinned package (`ca-certificates`
  20250419~deb12u2, 148 public CAs, its script unmodified). It counts every external process and compares the bundle's
  bytes and every link. Times: ABAB, 5 runs a side, on a 16 GB Mac at a load average near 30. Raw: `raw.txt`,
  `raw-slow-cpu.txt`.

## Numbers

Processes for the whole entrypoint; 8 of them, on both sides, are its time stamps and its check of the file.

| Case | Before | After | Store |
|---|---|---|---|
| First start | 919 | 17 | identical |
| Restart on the same disk, same certificate | 620 | 17 | identical |
| Restart on the same disk, another certificate | 620 | 17 | differs, see below |

With another certificate on a kept disk, Debian's tool updates the bundle but not the hash link, so OpenSSL and Python
(which look a CA up by hash) don't find the new one. The new step makes the link again, and they do.

| Time, rough (loaded Mac) | Before, median (range) | After, median (range) |
|---|---|---|
| Normal | 7,697 ms (6,149 to 19,026) | 339 ms (95 to 395) |
| `taskpolicy -b` (efficiency cores, a stand-in for a small CPU), 3 runs | 24,829 ms (22,854 to 31,285) | 384 ms (341 to 880) |

macOS starts processes far more slowly than the container, so these times show the direction only. Don't quote them.

Network conditions don't apply: the step makes no request. Interrupted writes, a missing last newline, a hash another CA
already has and each step failing are held by `app/runner/test/image/entrypoint.test.ts`.

## The wait before it

The entrypoint looks for the file once a second. A start that slept would show at least 1,000 ms plus the update (664 ms
at the fastest), so at most 2 of the 25 (1,674 and 2,351 ms) can have slept, and slow starts would look the same.
Cloudflare documents the file as there at start. Left as it is. From now on `ca_wait_ms` answers this by itself: about
1,000 ms or more means a sleep.

## What got worse

- The image holds a second copy of the public bundle (about 220 KB, `/opt/inhouse/ca-base.crt`).
- The entrypoint now does by hand what Debian's tool did. A package that brings an `update-ca-certificates` hook (a Java
  keystore, say) would be missed, so the image build fails if one appears. Today there is none.

## Limiter

The rest of the cold start: the platform's own start, Node (200 to 900 ms in the same results) and the session.

## Conclusion

Ship it. Not proven here: the time in a real container, which the next sandbox bench's `ca_wait_ms` will show. CI's
runner job checks the store in the real image against Debian's tool.
