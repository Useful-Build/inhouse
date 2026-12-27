# CI runners: GitHub-hosted and faster platforms

Every job in `.github/workflows/ci.yml` asks for:

```yaml
runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}
```

With the repository variable unset, that is `ubuntu-latest` exactly as before: a GitHub-hosted Linux runner (4 vCPU,
16 GB RAM), free on this public repository. Nothing changes until someone sets the variable.

## Switching ci.yml to a faster platform

1. Install the provider's GitHub App on the `Useful-Build` organization, covering this repository.
2. Online, set the repository variable (Settings -> Secrets and variables -> Actions -> Variables):

   ```sh
   gh variable set CI_RUNNER --body blacksmith-4vcpu-ubuntu-2404
   ```

   The next `ci.yml` run asks for that label. To go back:

   ```sh
   gh variable delete CI_RUNNER
   ```

3. Watch one PR run and one merge-queue run before trusting it. Delete the variable if any job fails to start or behaves
   differently.

Keep the workflows that hold secrets (`preview.yml`, `preview-cleanup.yml`, `deploy.yml`, `nightly.yml`,
`sandbox-test-deploy*.yml`, `ship.yml`) on GitHub-hosted runners: only `ci.yml` reads `CI_RUNNER`.

Blacksmith's Linux runners use the same Ubuntu runner image and Docker, so the `container:` jobs should behave the same;
confirm that in the pilot run before relying on it.

### Runner sizes

The labels mirror today's 4 vCPU `ubuntu-latest` at `blacksmith-4vcpu-ubuntu-2404`. Bigger runners make the single-worker
shards (`e2e`, `visual`, `test-build`) and Vitest shards shorter when wall time matters more than spend:

| Label | vCPU | List price | Use |
|---|---|---|---|
| `blacksmith-2vcpu-ubuntu-2404` | 2 | $0.004/min | tiny jobs such as `changes`, `proof`, `timings` |
| `blacksmith-4vcpu-ubuntu-2404` | 4 | $0.008/min | same size as `ubuntu-latest`; default switch |
| `blacksmith-8vcpu-ubuntu-2404` | 8 | $0.016/min | `e2e`, `unit`, `test-build`, `fast`, `visual` |

Blacksmith includes 3,000 x64 2-vCPU minutes a month free (larger runners consume them proportionally) and has no
concurrency cap; GitHub Team caps concurrent jobs per repository at 60.

## What we measured (27 Nov to 27 Dec 2026)

- GitHub's usage API reports **387,612 Linux minutes (6,460 hours)** for this repository over the rolling 30 days.
  Standard GitHub-hosted runners are free for public repositories, so the billed amount is $0; the list-price
  equivalent at $0.006/minute is about $2,326.
- 25 Dec alone created 176 `ci` runs and 359 `preview` workflow runs, 21,777 billed Linux minutes. `ci` job time was
  17,355 minutes (about 120 per full run across 28 jobs); preview 573; the default CodeQL setup about 754.
- A full `ci` run's own work fits in about 6 to 10 minutes of critical path, but GitHub's 60-job cap made recent runs
  wait 11 to 48 minutes for runners: one green run on 26 Dec took 71 minutes from request to green while its jobs did
  123 job-minutes of work.
- T3 Code (`pingdotgg/t3code`, `.github/workflows/ci.yml`) runs every CI and release job on `blacksmith-*` runners and
  releases across a half-dozen desktop/mobile targets in under 10 minutes.

## What it would cost

At the current volume, before any speed-up:

- Blacksmith 4 vCPU: 387,612 x $0.008/min = **about $3,100/month** (less ~$12 credit for the free tier).
- Blacksmith 8 vCPU: about **$6,200/month**.
- Depot (Developer $20/month includes 2,000 minutes, then $0.006/min; Startup $200 includes 20,000): about
  **$2,334/month** (Developer) or **$2,406/month** (Startup) at the same volume.

Blacksmith's own claim is about 2x the single-thread speed of GitHub's runners, so the same work should take roughly
half the minutes: about $1,550/month on 4 vCPU Blacksmith (or ~$1,200 on Depot) and about half the runner-hours. It is
still a new monthly bill on a repository whose GitHub-hosted minutes are free. Land the waste cuts first (preview
build, base test ids, container starts), then use a variable switch to pilot 8 vCPU on the four slowest shards and
compare push-to-green on the scorecard before moving every job.
