# 0042. SemVer releases after house QA

- Status: accepted, 2026-12-31 (Wasim)
- Amends: [0019](0019-deploy-on-merge-with-rollback.md) item 3 (a GitHub release per deploy)
- Rules: `VERIFY.md` §5

## Context

Every merge made a GitHub Release `vYYYY.MM.DD.N` for the demo deploy. Nothing named what had passed QA, so there was
no version a brand release could take and no changelog a person could read.

## Decision

1. Inhouse uses Semantic Versioning from `v1.0.0`. PATCH is a fix, MINOR a compatible feature, MAJOR comes later. The
   version is `version` in `app/package.json`.
2. Each ship loop whose house QA passes cuts one version: the tag `vX.Y.Z` on the commit QA tested, and one GitHub
   Release with plain notes.
3. GitHub Releases are the changelog. The repo has no changelog file.
4. A brand release pins a version. A rollback for a brand is a release of the previous version.
5. A merge into `main` still deploys the demo but makes no tag and no release. The run's summary names the commit and
   the Worker version id.

## What doesn't change

- Deploy on merge, and the demo's rollback by Worker version id (0019).
- The old `vYYYY.MM.DD.N` releases and tags stay. So does `runner-libreoffice-*`, which the runner image downloads from.
