# Ship specs

One ship spec per project: `<topic>.spec.ts`. One test per acceptance scenario, titled `S<n>: <plain sentence>`.
The title is the card shown before the scenario's clip in the reel.

They run only with `SHIP=1` (the `ship-desktop` project; `ship-phone` too with `PHONE=1`, phone being frozen, decision 0031), against a preview with `BASE_URL`, by the
`ship` workflow. From P2 on, backend phases dispatch it with `build=test`: the workflow builds the test build and
runs the specs with `E2E_TEST_BUILD=1` (`playwright.config.ts` starts the product Worker and the test hub, and makes
the test issuer key for signing members in) instead of using a preview. `npm run test:e2e` never runs them. Seed state through the `fx` fixture (`e2e/support/fx.ts`), wait on conditions,
never on time.

The title cards are drawn by ffmpeg in the reel job (no per-spec code): the scenario title, the viewport and the short SHA.

The preview is built from the PR's merge commit while the specs run at the head SHA. Since main stopped requiring
branches to be up to date (decision 0028, merge queue), the two trees can differ on any PR whose base moved; record
the reel soon after a push, and the queue tests the combined result before it merges.
