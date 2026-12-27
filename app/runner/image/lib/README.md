# Libraries for HTML files

Files here are copied into the runner image at `/opt/inhouse/lib/`, read-only, for the agent to inline into an HTML file
it makes (Bash has no network, and a saved HTML file may load nothing from another address). Each one is pinned: the
Dockerfile checks its SHA-256 at build time and `test/image/lib.test.ts` checks the file against the same hash.

| File | What | Version | Source | SHA-256 |
|---|---|---|---|---|
| `chart.umd.min.js` | Chart.js, the UMD build (`window.Chart`) | 4.6.1 (published 2026-10-22) | npm `chart.js@4.6.1`, `dist/chart.umd.min.js` less its last `sourceMappingURL` line (no map ships with it) (tarball integrity `sha512-hJyniucsFmq//EvXYvJ6c6mahPoI3kaxdjVH8awTaJ/fDNWeSqqqArixMJWkWNN6fcYvPU3HneSANFNYtRi61g==`, read 2026-12-04) | `c17f2ce49fb9c71ef7fb39c03f868804ac5ab34730149976eebe6b7f807bef0c` |
| `chart.js-LICENSE.md` | Chart.js's MIT licence, from the same package | | | |

To bump: `npm pack chart.js@<version>` in an empty folder, check the tarball's integrity against
`npm view chart.js@<version> dist.integrity`, copy `package/dist/chart.umd.min.js` and `package/LICENSE.md` here, delete the
`//# sourceMappingURL=` line at the end of the script, and
update the version, the integrity and the SHA-256 in this table, in the Dockerfile and in `test/image/lib.test.ts`.
