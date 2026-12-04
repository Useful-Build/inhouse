# Libraries for HTML files

Files here are copied into the runner image at `/opt/inhouse/lib/`, read-only, for the agent to inline into an HTML file
it makes (Bash has no network, and a saved HTML file may load nothing from another address). Each one is pinned: the
Dockerfile checks its SHA-256 at build time and `test/image/lib.test.ts` checks the file against the same hash.

| File | What | Version | Source | SHA-256 |
|---|---|---|---|---|
| `chart.umd.min.js` | Chart.js, the UMD build (`window.Chart`) | 4.6.1 (published 2026-10-22) | npm `chart.js@4.6.1`, `dist/chart.umd.min.js`, byte for byte (tarball integrity `sha512-hJyniucsFmq//EvXYvJ6c6mahPoI3kaxdjVH8awTaJ/fDNWeSqqqArixMJWkWNN6fcYvPU3HneSANFNYtRi61g==`, read 2026-12-04) | `87364cc2b2a76a6684929e7d6b80b18a897794db38400caff1fcf1791c6925d2` |
| `chart.js-LICENSE.md` | Chart.js's MIT licence, from the same package | | | |

To bump: `npm pack chart.js@<version>` in an empty folder, check the tarball's integrity against
`npm view chart.js@<version> dist.integrity`, copy `package/dist/chart.umd.min.js` and `package/LICENSE.md` here, and
update the version, the integrity and the SHA-256 in this table, in the Dockerfile and in `test/image/lib.test.ts`.
