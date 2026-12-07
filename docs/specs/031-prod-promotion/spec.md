# Spec 031: Automatic Prod promotion

Status: Draft (owner intent 2026-12-07; supersedes the 2026-10-24 draft in PR #142; OD1–OD3 open)
Date: 2026-12-07
Traceability: enforced
Builds on: ADR-0008 (promote Pages through `main` and release tags; amended below), ADR-0010, `docs/operations/release.md` (R1–R6), `docs/process/workflow.md` (merge authority, "Separate merge from enable", operator sequences), Specs 014 (digest), 026 (cost guard), 027 (`/health` components), 028 (`digest.translation`)

## Intent

The owner, 2026-12-07: "The real problem is that we have no automatic path
that takes finished work to production." Today nothing reaches Prod unless
the owner starts a release. On 2026-12-07 `main` was 32 days ahead of the Prod
tag `v0.3.9`, and four code PRs (#192, #193, #194, #203) were waiting. No one
had blocked them. No one had asked for a release.

Observable outcome: a change merged to `main` reaches Prod without anyone
starting it, and is verified there. A failure stops the promotion, or rolls
back the code, and shows as a red run. The owner is asked only when a change
crosses the boundary of Prod behavior that the owner keeps (Behavior 2). Two
numbers show whether it works: the lead time per Prod tag, and how many days
the oldest code commit on `main` has waited for Prod.

Terms:
- **Prod tag**: a `vX.Y.Z` tag. Until this spec it was the only way to deploy Prod.
- **Lead time**: the time from a commit's merge into `main` to the Prod tag that carries it.
- **Promotion**: one run of `.github/workflows/promote-production.yml` for one green `main` commit.
- **Owner boundary**: the changes that need the owner before Prod (Behavior 2).
- **On-demand run**: `POST /digest/run` starts one job run now instead of at the daily cron.

## Evidence

Source: `/Users/unknowntpo/.orca/bots/osskbbot/reports/dev-to-prod-speed.md`
(2026-12-07, read-only measurements), sections 1, 2 and 4.

- The machines are fast. Merge to verified Dev takes 6–8 minutes. Tag to Prod
  deployed takes about 5 minutes (`v0.3.9`: 5 min 20 s).
- The waits are people and crons. For #203: 17 h 54 min waiting for the Dev
  digest cron, then an owner tag, then a deploy window, then the Prod cron.
  Earliest Prod fix under the current process: about 18.5 hours after merge.
- With an on-demand run on Dev and on Prod, the same fix reaches Prod about
  25 minutes after merge (report, section 2).
- The Dev/Prod lag already shows on Prod. On 2026-12-07 Prod `/health`
  `costGuard.status` was `tripped` (old rule), and Dev was `ok` (the #192
  rule). Same account, same numbers, opposite answers.
- The trigger token `MANUAL_TRIGGER_TOKEN` opens every Worker route
  (`/run`, `/cost-guard/reset`, `/sre-agent/drill`, ...). It lives only in the
  owner's Keychain, so CI cannot start a verification run.
- `production` has no protection rule today (`gh api .../environments`). The
  owner's approval of a Prod deploy is a convention only.

## Example

Real data, captured 2026-12-07 06:56 UTC. `origin/main` = `b465df9`; newest tag `v0.3.9`.

**Lead time per Prod tag** (`bun run release:lead-time`; code commits only):

| Prod tag | Tagged (UTC) | Code commits | Median | Max |
| --- | --- | --- | --- | --- |
| `v0.2.0` | 2026-08-31 02:33 | 7 | 4.52 d | 4.75 d |
| `v0.3.0` | 2026-10-19 09:38 | 77 | 6.35 d | 48.41 d |
| `v0.3.2` | 2026-10-24 01:30 | 57 | 1.02 d | 4.58 d |
| `v0.3.3` | 2026-10-28 00:43 | 26 | 1.9 d | 3.81 d |
| `v0.3.4` | 2026-10-28 02:53 | 2 | 0.01 d | 0.02 d |
| `v0.3.6` | 2026-10-28 11:00 | 2 | 0.06 d | 0.07 d |
| `v0.3.9` | 2026-11-05 00:50 | 1 | 0.87 d | 0.87 d |

(`v0.1.0`, `v0.3.1`, `v0.3.5`, `v0.3.7`, `v0.3.8` omitted; the command prints all 12.)
The command ends: "`origin/main` is 4 code commit(s) ahead of Prod (`v0.3.9`);
the oldest has waited 31.74 days (limit 3)." (printed about 07:10 UTC). With `--check` it exits 1.

When the owner pushed releases in person (`v0.3.4`–`v0.3.6`) the lead time
was 15 minutes to 1.5 hours. When no one did, it was days to weeks.

**The first automatic promotion, classified by Behaviors 1, 2 and 4**
(`git diff --name-status v0.3.9..b465df9`, 65 paths):

| Commit | Deploys | Owner rule | On-demand run |
| --- | --- | --- | --- |
| `fd81621` #191, `18a4624` #195, `d78fa34` #199 (docs) | no | — | — |
| `a419745` #192 cost guard budget | yes | `flag-default` (`cost-guard/guard.ts`), `cost` | — |
| `49b540d` #193 `/health` `alarmAt` | yes | — | — |
| `73fd45b` #194 SRE agent $0.10 cap | yes | `cost` (`sre-agent/src/state.ts`) | — |
| `b465df9` #203 translator model | yes | `flag-default` (`signals/profile.ts`), `cost` (`digest/estimate.ts`) | `digest` |
| this PR | yes | `promotion-machinery` (`.github/`, `scripts/release/`) | `digest` |

So the range deploys, needs the owner, and runs the digest once on Dev and once
on Prod. The run summary's first line, from `classify --head origin/main` at
`f778960` (after #204 merged; same rules, with a GitHub token):
"**High risk: waits for your approval on `production`.** flag-default in
`apps/data-publisher-worker/src/cost-guard/guard.ts` (#192)." The table under
it lists #191–#204 with `low`, `flag-default, cost` or `cost` each. `bun scripts/release/promote.ts classify --head origin/main` printed
this result (without a GitHub token it also listed `labels-unknown`, and
"Would stop: the production environment could not be read"). The rules over-ask on purpose: 3 of the 4 waiting code PRs touch
the owner boundary. The owner approves this batch once, on the GitHub
`production` environment. Later fixes like #193 promote without the owner.

**The verification on today's data** (anonymous `GET`, 2026-12-07 07:30 UTC,
fed to `componentsOf`, `runStartedAt`, `judgeDigest`):

| Check | Dev | Prod |
| --- | --- | --- |
| `/health` components | 12, all `ok` | 7; `cost-guard` `warn`, others `ok` |
| `digest.lastRun` | `ok`, started 22:47:11, 83 s | `ok`, started 23:17:38, 85 s |
| `notTranslated` / `translatable` | absent (runs before #203 do not record them) | absent |
| zh-Hant digest (`/api/digest?projectId=apache-kafka&locale=zh-Hant`) | 200, **0 Han characters** in 349,678 → `regressed` | 200, **0 Han characters** in 346,026 → `regressed` |
| `/` app shell, `/api/feed` release | pass | pass |

The zh-Hant row is the stopped translator that #203 fixes: Behavior 7 would
have failed both environments on the first run after 2026-11-20. A Prod
`cost-guard` `warn` before the deploy is not blamed on the deploy (PP11).

**#203 under this spec** (times from the report, section 2):

| UTC | Event |
| --- | --- |
| 04:48 | merge |
| 04:54 | Dev deployed, deployed E2E green |
| 04:55–05:00 | `verify-development`: `POST /digest/run` with the verify token; `/health.digest.lastRun` ok; `notTranslated` 3 of 41; the zh-Hant digest has Han characters |
| 05:01 | `promote-production.yml` classifies: owner needed (`cost`) → waits on `production` |
| owner + 0 min | owner approves; Pages and Worker deploy |
| + 1–6 min | Prod verification: `/health` components vs the snapshot; `/` and `/api/feed`; one Prod digest run |
| + 7 min | tag `v0.3.10` pushed with the evidence line |

## Forces (約束)

| ID | Force | Kind | Source | Conflicts with |
| --- | --- | --- | --- | --- |
| FC1 | Finished work reaches Prod without anyone starting it | quality (owner) | owner 2026-12-07; 32 days, 4 PRs waiting | FC3, FC5 |
| FC2 | The public site must not break or serve wrong data | hard limit | ADR-0008; report 5.1 class A incidents | FC1 |
| FC3 | Changes at the owner boundary wait for the owner | owner rule | `workflow.md` merge authority ("production deploys and release tags"); owner 2026-12-07 | FC1 |
| FC4 | A failed Prod deploy is undone without a person; data stays manual | quality | owner 2026-12-07 (design decision 2); Cloudflare rollbacks; ADR-0010 pointers | FC6 |
| FC5 | Verify a job by running it now, not by waiting for its cron | quality | #203: 17 h 54 min waiting for the Dev cron | FC7, FC8 |
| FC6 | Some changes cannot be rolled back | platform limit | `wrangler rollback` cannot cross a Durable Object migration; R2 releases are immutable | FC4 |
| FC7 | The digest's model budget: 5,000 neurons a day per environment, 10,000 free per account; the gateway allows 60 requests an hour, a run sends about 38 | platform limit | Spec 014; runbook "digest limits"; #203 measured 1,705 cold, 1,339 steady | FC5 |
| FC8 | No credential that opens every route goes to GitHub | hard limit (owner) | owner 2026-12-07 (design decision 4); report 4.1 | FC5 |
| FC9 | A broken automatic path is visible without anyone looking for it | quality | 32 days without a release went unnoticed | — |
| FC10 | Merging this spec's PR changes nothing on Prod | owner rule | owner 2026-12-07; `workflow.md` "Separate merge from enable" | — |
| FC11 | Deploys stay out of the cron windows | platform limit | report section 2 step 9; PR #142 windows | FC1 |
| FC12 | Keep Dev and Prod as two environments | owner decision | owner 2026-12-07 (design decision 1); report section 5 | — |
| FC13 | A late approval never moves Prod backwards | hard limit | GitHub approvals wait up to 30 days | FC1 |
| FC14 | The owner gets a chance to look at every Prod promotion before it deploys, also one that needs no approval; silence means go | quality (owner) | owner 2026-12-07 (feedback on PR #206, item 1) | FC1 |
| FC15 | A high-risk promotion is obvious: the first line says which rule, PR and file, and the owner is notified | quality (owner) | owner 2026-12-07 (item 2) | — |
| FC16 | Feature flags take part in the automation | quality (owner) | owner 2026-12-07 (item 3) | FC3, FC17 |
| FC17 | A flag is a wrangler `var`, so it is part of the deployed version: turning it on or off is a deploy, and a Worker rollback restores the previous value. For Pages `vars` this is a hypothesis until the first rollback | platform fact | `apps/*/wrangler.*.jsonc` `vars`; Cloudflare Workers "Versions": a version holds code and configuration | FC16 |
| FC18 | No new external service for notices (no Slack, no Notion) | owner rule | owner 2026-12-07 (item 2) | FC15 |

Problem: promote every green `main` commit to Prod, verified by real runs and
`/health`, with an owner wait only at the owner boundary, a rollback without a
person, and no all-routes credential in GitHub.

Solution Space:

| Design | FC1 | FC2 | FC3 | FC4 | FC5 | FC8 | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Null: tags by hand (today) | worsens (32 days) | satisfies | satisfies by convention | trades (manual) | worsens | satisfies | rejected: the problem |
| PR #142: a read-only readiness checker with 8 gate kinds and `policy.json` | no change (it tells, does not deploy) | satisfies | satisfies | partial (slice 4) | no change | satisfies | rejected now: it does not shorten lead time (report section 3) |
| Every `main` push deploys Prod with no owner wait | satisfies | trades (rollback only) | **worsens** | satisfies | satisfies | satisfies | rejected: crosses FC3 |
| **Chosen: a `workflow_run` promotion; owner wait only for boundary changes; on-demand runs with a restricted token** | satisfies | satisfies (Dev run + Prod checks + rollback) | satisfies (GitHub required reviewer) | satisfies for code | satisfies | satisfies | chosen |
| The same, inside `ci.yml` | satisfies | **worsens**: a new `main` push cancels the run between deploy and rollback | satisfies | worsens | satisfies | satisfies | rejected: `ci.yml` cancels in progress |

Kept from PR #142: the deploy windows as a file checked against the crons
(Behavior 6) and the smoke check with rollback after the deploy (Behaviors 7,
8). Deferred: the 8 gate kinds and `policy.json` (Non-goals).

## Behavior

1. **What deploys.** A promotion deploys when the range from the newest tag
   to the candidate changes a path under `apps/`, `packages/`, `.github/` or
   `scripts/`. The same list defines a code commit for lead time. (FC1)
2. **The owner boundary.** The promotion waits for the owner when the range
   does any of the following. Each is a machine rule in
   `scripts/release/promotion.ts` (`OWNER_RULES`):
   - `prod-config`: changes `apps/*/wrangler.production.jsonc` (a Prod flag,
     setting, cron, binding, or a Durable Object migration);
   - `flag-default`: changes a file that decides what an unset flag means;
   - `cost`: changes a cost cap or the cost guard;
   - `deletes-data`: changes the retention job;
   - `new-public-surface`: adds a Pages Function route;
   - `promotion-machinery`: changes `.github/`, `scripts/release/`, the
     deploy windows, or the Pages deploy script;
   - `label`: a PR in the range has the label `needs-owner`;
   - `labels-unknown`: the labels could not be read.

   The owner's wait is the GitHub `production` environment's required
   reviewer: such a promotion runs in `production`. Any other promotion runs
   in `production-auto`, which has no reviewer but a wait timer (Behavior
   12). A rule matches the range's diff or any single PR's own diff, so a
   file one PR changed and a later PR changed back still asks. With the
   switch on (Behavior 14), a promotion that needs the owner fails before it
   deploys when `production` has no required reviewer. (FC3)
3. **The restricted token.** The Worker secret `VERIFY_TRIGGER_TOKEN` opens
   only a real `POST /digest/run`. It does not open a dry run (a dry run
   returns raw model output), or any other route. A blank secret matches
   nothing. A run with it is refused within 60 minutes of the last run's end
   (`verify-too-soon`, with `retryAfter`), and after one accepted run in a UTC
   day (`verify-daily-limit`). The manual token is unchanged and not limited.
   GitHub holds the Dev copy as `DEV_VERIFY_TRIGGER_TOKEN` (environment
   `development`) and the Prod copy as `PROD_VERIFY_TRIGGER_TOKEN`
   (environments `production` and `production-auto`). (FC5, FC7, FC8)
4. **Dev on-demand verification.** After `e2e-development` on every `main`
   push, the job `verify-development` finds the jobs the range affects
   (`JOB_PATHS`; today only `digest`). For each, it waits for one real run of
   the deployed code and judges it (Behavior 7). A run counts when it started
   after this deploy, or, if an earlier push brought the change, after that
   commit. Without the token it warns and passes, unless the switch is on;
   then it fails. (FC5)
5. **Forward only.** A promotion proceeds only when the candidate is on
   `origin/main`, differs from the newest tag, and has that tag as an
   ancestor. The order is checked again after any approval wait, before
   anything deploys. (FC13)
6. **Deploy windows.** `docs/process/deploy-windows.json` holds the daily UTC
   windows: Prod deploys wait outside `production.deploy`; on-demand digest
   runs wait outside their environment's quiet window. A test fails when a
   Prod cron is less than 20 minutes from a window edge, or a digest cron
   less than 60 minutes. (FC7, FC11)
7. **Verification.** Each check ends `pass`, `regressed` or `undetermined`.
   - Prod parts: `/health` answers; no `/health` component turns `failed` or
     `unknown`, or disappears, compared with a snapshot taken before the
     deploy; `/` and `/api/feed` pass if they passed before. A regression
     must hold for 3 minutes (a new Worker can answer `unknown` briefly).
   - Digest: `lastRun.ok` and not a dry run; `notTranslated / translatable`
     ≤ 20 %; the zh-Hant digest the page reads contains Han characters. A
     run cut short by the neuron cap is `undetermined`.
   - Every refusal of the on-demand run has a stated verdict (403 off → pass;
     401, 503, daily limit, a retry past the time limit, no run within
     150 minutes → undetermined).
   (FC2, FC5)
8. **Rollback.** When a deploy step fails, or the Prod verification is
   `regressed`, the promotion returns Pages and the Worker to the versions
   that were live before it (the snapshot). A part still on that version is
   left alone. `undetermined` does not roll back and does not tag; the code
   stays on Prod and the next promotion verifies the range again. A
   verification step that stops with an error before it writes a verdict is
   treated the same as `undetermined`. Data is never rolled back
   automatically. (FC4, FC6)
9. **The record.** After a pass, the promotion pushes the next patch tag
   (`v0.3.9` → `v0.3.10`) at the candidate. The tag message is one evidence
   line: the commit, the base tag, the `/health` components, and the passed
   checks. The tag is pushed with `GITHUB_TOKEN`, so it does not start
   `ci.yml`'s tag deploy again. (FC1)
10. **Drift and lead time.** `bun run release:lead-time` prints the lead time
    per Prod tag and how far `main` is ahead. A daily scheduled job runs it
    with `--check` and fails when the oldest code commit not on Prod waited
    more than `PROD_DRIFT_MAX_DAYS` days (repository variable, default 3).
    (FC9)
12. **A look before every deploy, and a notice.** (FC14, FC15, FC18)
    - `classify` writes the run summary the owner reads. Its first line is
      either "**High risk: waits for your approval on `production`.**" with the
      first matching rule, file and PR (for example "flag-default in
      `apps/data-publisher-worker/src/cost-guard/guard.ts` (#192)"), or
      "**Low risk: deploys after a 15-minute wait unless you cancel this run.**"
      Then: each PR of the range with its own risk and on-demand run, why it
      needs the owner, the checks after the deploy, the undo, and how to stop it.
    - `production-auto` has a GitHub wait timer (recommended 15 minutes, OD5).
      The deploy job waits that long before it starts. The owner vetoes by
      **Cancel workflow** on the run. With no action, it deploys. A cancelled
      promotion comes back with the next green `main` push; to stop it for
      longer, label the PR `needs-owner` or turn the switch off.
    - With the switch on, `classify` fails before anything deploys when
      `production-auto` has no wait timer of at least one minute (PP4).
    - Notice: with the switch on, `classify` comments once on each PR of the
      range (marker `<!-- spec-031-promotion -->`): its risk, what happens next,
      and the run link. GitHub notifies the PR's participants, the owner
      included, by email and in the GitHub app. A high-risk promotion also
      sends GitHub's own review request of the required reviewer. No other
      service is written to.
13. **Feature flags in the automation** (slice 2, `[pending]`). (FC16, FC17)
    Flags stay wrangler `vars`. A flag value is part of the deployed version
    (FC17), so the promotion already moves it. These rules decide who sets it:
    - Dev: the feature PR may set its flag on in `wrangler.development.jsonc`
      while Prod stays off. The flag is on in Dev after the Dev deploy, and
      `verify-development` runs the flag's job when the job is in
      `JOB_PATHS`. This amends "Separate merge from enable" for Dev only.
    - Prod: a flag turns on only through `wrangler.production.jsonc` (rule
      `prod-config`), so it always waits for the owner's one approval on
      `production`. An enable PR that changes only Prod `vars` may merge
      without the owner, because that approval is the owner's decision (OD7).
    - Kill switch: a Prod enable is its own promotion (the range holds only
      the `vars` change). A regressed check rolls the Worker back to the
      previous version, which turns the flag off and changes no code. When the
      range also holds code, the rollback turns both back.
    - Low-risk flags on Prod without the owner: not in this spec (OD8).
14. **The switch.** Nothing deploys to Prod automatically unless the
    repository variable `PROD_AUTO_DEPLOY` is `true`. With it unset, each
    green `main` push still runs `classify`, which writes what would happen
    to the run summary. A tag pushed by hand still deploys through `ci.yml`.
    (FC10)

## Acceptance

### Behavior
- PP1: Given the Worker secrets `MANUAL_TRIGGER_TOKEN` and `VERIFY_TRIGGER_TOKEN`, when `POST /digest/run` carries the verify token, then the digest object receives `/run?verify=1`; the same token on 13 other `POST` routes and on `?dryRun=1` answers 401 or 404 and reaches no job; a blank verify secret matches nothing. Evidence: `verify-token.test.ts`.
- PP2: Given one accepted verify run today, when a second verify request arrives, then it answers 409 `verify-daily-limit`; within 60 minutes of the last run's end it answers 409 `verify-too-soon` with `retryAfter`; a refusal or an `already-running` answer is not counted; the manual token is not limited. Evidence: `verify-token.test.ts`.
- PP3: Given a range's `git diff --name-status` and its PR labels, when the promotion classifies it, then "deploys" and "needs the owner" match the test plan table, including the real commits of `v0.3.9..b465df9`. Evidence: `prod-promotion.test.ts`.
- PP5: Given a range, when the promotion lists affected jobs, then only a change under the digest runner or the digest pipeline selects `digest`. Evidence: `prod-promotion.test.ts`.
- PP7: Given the deploy windows, when the time is inside one (also past midnight), then the deploy waits until its end; outside, it does not wait. Evidence: `prod-promotion.test.ts`.
- PP8: Given both wrangler configs and `deploy-windows.json`, when the test reads them, then every Prod cron ±20 min and each digest cron ±60 min is inside a window; a cron outside is reported. Evidence: `prod-promotion.test.ts`.
- PP9: Given a digest `lastRun` and the zh-Hant digest, when they are judged, then a translated real run passes; a failed or dry run, more than 20 % untranslated, or no Han characters is `regressed`; a capped run is `undetermined`. Evidence: `prod-promotion.test.ts`.
- PP11: Given the `/health` components before and after the deploy, when they are compared, then a part that turns `failed`/`unknown` or disappears is `regressed`; a part already bad, or a change to `warn`/`stale`, is not. Evidence: `prod-promotion.test.ts`.
- PP13: Given tags up to `v0.3.9`, when a promotion passes, then the record tag is `v0.3.10` and its message is the evidence line. Evidence: `prod-promotion.test.ts`.
- PP14: Given the real commit times of `v0.3.9..b465df9`, when the drift is computed on 2026-12-07 06:56 UTC, then it is 4 commits, 31.73 days, over the limit 3; lead time per tag is tag time minus commit time. Evidence: `prod-promotion.test.ts`.
- PP21: Given a range's PRs and their own classification, when `classify` writes the summary, then a high-risk first line names the first rule, file and PR, and a low-risk first line names the wait and the cancel; each PR row shows its risk and on-demand run; each PR gets one comment with the marker, never a second; only `classify` may comment. Evidence: `prod-promotion.test.ts`.
- PP15: Given the workflow files, when the test parses them, then only the `promote` job deploys Prod automatically and only when `vars.PROD_AUTO_DEPLOY == 'true'`; it runs in `production` exactly when the owner is needed; the promotion never cancels in progress and shares the `pages-production` lock with the tag deploy; no workflow reads `secrets.MANUAL_TRIGGER_TOKEN`; the drift check is scheduled. Evidence: `prod-promotion.test.ts`.

### Failure and retry
- PP4: Given the switch on, when a promotion needs the owner and `production` has no required reviewer, or any other promotion and `production-auto` has no wait timer of at least one minute, or the environment cannot be read, then `classify` fails before anything deploys. Evidence: `prod-promotion.test.ts`.
- PP6: Given a candidate not on `main`, equal to the newest tag, or behind a tag pushed after it, when the order is checked, then the promotion stops without deploying; the newest tag is chosen by version. Evidence: `prod-promotion.test.ts`.
- PP10: Given a Worker that refuses or never finishes the on-demand run, when the verification runs, then exactly one request is sent; it waits for a quiet window or `retryAfter`; each refusal and a 150-minute timeout end `undetermined`, never `pass`, except a digest that is off. Evidence: `prod-promotion.test.ts`.
- PP12: Given the snapshot of the live versions, when a rollback runs, then each part whose live version differs from the snapshot (or cannot be read) returns to it, and a part still on it is left alone; the workflow rolls back only after a failed deploy step or a `regressed` verdict and tags only after `pass`. Evidence: `prod-promotion.test.ts`.
- PP16: [deploy] Given the switch on, when a promotion's Prod verification is red, then the run is red, the summary names the failed check, and for `regressed` the Rollback step lists both parts as rolled back or already on the snapshot version. Evidence: the run's summary at the first occurrence (no drill exists; see OD4).

### Feature flags (slice 2)
- PP22: [pending] Given a feature PR that sets its flag on in `wrangler.development.jsonc` and off in Prod, when it merges, then `verify-development` runs the flag's job on Dev and the Prod promotion classifies the range inside the boundary.
- PP23: [pending] Given a range that changes only `vars` in `wrangler.production.jsonc`, when `classify` runs, then the summary's first line reads "flag enable" with each flag's old and new value, and the promotion waits on `production`.
- PP24: [pending] Given a flag-only promotion whose Prod check regresses, when the rollback runs, then the Worker returns to the previous version and `/health` shows the flag's job off again.

### Budget
- PP17: [measure] Neurons a day per environment: 1 verify run + 1 scheduled run ≤ 2 × 1,705 (cold) = 3,410, under the digest's 5,000 cap, so the scheduled run is never `limited` by a verification. The account's worst case does not move: the digest caps (5,000 per environment) and the embedding cap (2,500) already bound it, and a verification spends inside the digest cap. The added spend is at most 1,705 neurons per environment on a day a digest change lands. If the account is already past its 10,000 free neurons that day, that costs 2 × 1,705 × $0.011 / 1,000 = $0.04; every day of a month: $1.16. Command: `bun run verify:health --target dev` → `digest.today.estimatedNeurons` the day after a verification.
- PP18: [measure] Time from Dev deployed to Dev verified for a digest change ≤ 10 minutes (baseline #203: 17 h 54 min). Command: the `verify-development` job's duration in the run.

### Observability
- PP19: [deploy] Given `main` is ahead of Prod by more than `PROD_DRIFT_MAX_DAYS`, when the daily drift job runs, then it is red with "main is ahead of Prod by more than N days". Expected on the first day after merge (31+ days) until the first promotion. Evidence: the `Promote to production` run list.
- PP20: [deploy] Given the switch on, when the first promotion passes, then tag `v0.3.10` exists with the evidence line, and Prod `/health` `costGuard.status` is `ok` (the #192 rule). Evidence: `git show v0.3.10`, Prod `/health`.

## Test plan

Scope:
- `scripts/test/prod-promotion.test.ts` reads `scripts/test/prod-promotion.cases.ts`
  and calls `classify` and `affectedJobs` from `scripts/release/promotion.ts`
  (PP3, PP5). The same file tests the other pure functions of that module
  (PP4, PP6–PP14) with fake clocks and fake Workers, and parses
  `.github/workflows/promote-production.yml` and `ci.yml` (PP15). No network, no git.
- `apps/data-publisher-worker/test/verify-token.test.ts` calls the Worker's
  `fetch` with stub Durable Objects (PP1) and `DigestRunner.request` with an
  in-memory storage and clock (PP2).
- Not covered by tests: the Cloudflare and GitHub calls in
  `scripts/release/promote.ts` (`wrangler deployments status`,
  `wrangler rollback`, the Pages project and rollback API, the GitHub
  environment API). They run only on a real promotion (PP16, PP20).

<!-- test-plan:start scripts/test/prod-promotion.cases.ts -->
| id | case | changes | labels | deploy | owner | rule | jobs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PP3 | real: #191, #195, #199 (docs only) | M docs/operations/release.md | none | no | no | — | — |
| PP3 | real: #193 /health alarmAt | M apps/data-publisher-worker/src/health.ts; M apps/data-publisher-worker/src/index.ts; M packages/sre-agent/src/bundle.ts | none | yes | no | — | — |
| PP3 | real: #192 cost guard budget | M apps/data-publisher-worker/src/cost-guard/evaluate.ts; M apps/data-publisher-worker/src/cost-guard/guard.ts | none | yes | yes | flag-default, cost | — |
| PP3 | real: #194 SRE agent daily USD cap | M packages/sre-agent/src/state.ts | none | yes | yes | cost | — |
| PP3 | real: #203 translator model | M apps/data-publisher-worker/src/digest/run.ts; M apps/data-publisher-worker/src/signals/profile.ts; M packages/reference-pipeline/src/digest/estimate.ts | none | yes | yes | flag-default, cost | digest |
| PP3 | UI copy change | M apps/web/src/App.vue | none | yes | no | — | — |
| PP3 | Prod Worker config (flag, cron, binding, migration) | M apps/data-publisher-worker/wrangler.production.jsonc | none | yes | yes | prod-config | — |
| PP3 | Dev Worker config only | M apps/data-publisher-worker/wrangler.development.jsonc | none | yes | no | — | — |
| PP3 | retention (deletes R2 objects) | M apps/data-publisher-worker/src/retention/run.ts | none | yes | yes | deletes-data | — |
| PP3 | new Pages Function route | A apps/web/functions/api/members.ts | none | yes | yes | new-public-surface | — |
| PP3 | new shared helper of the Pages Functions | A apps/web/functions/_shared/cache.ts | none | yes | no | — | — |
| PP3 | existing Pages Function changed | M apps/web/functions/api/feed.ts | none | yes | no | — | — |
| PP3 | a workflow (credentials, the deploy itself) | M .github/workflows/ci.yml | none | yes | yes | promotion-machinery | — |
| PP3 | the promotion rules | M scripts/release/promotion.ts | none | yes | yes | promotion-machinery | — |
| PP3 | the deploy windows | M docs/process/deploy-windows.json | none | no | no | promotion-machinery | — |
| PP3 | code change, a PR in the range labelled needs-owner | M apps/web/src/App.vue | needs-owner | yes | yes | label | — |
| PP3 | code change, labels could not be read | M apps/web/src/App.vue | — | yes | yes | labels-unknown | — |
| PP3 | docs only, labelled needs-owner | M docs/specs/031-prod-promotion/spec.md | needs-owner | no | no | label | — |
| PP5 | digest runner changed | M apps/data-publisher-worker/src/digest/runner.ts | none | yes | no | — | digest |
| PP5 | digest pipeline changed | M packages/reference-pipeline/src/digest/translate.ts | none | yes | no | — | digest |
| PP5 | digest page changed (no run needed) | M apps/web/functions/api/digest.ts | none | yes | no | — | — |
<!-- test-plan:end -->

## Credentials and cost: how each can overshoot

| Path | Worst case | Bound |
| --- | --- | --- |
| `DEV_VERIFY_TRIGGER_TOKEN` leaks (any branch workflow in `development` can read it) | 1 extra Dev digest run a day | Behavior 3 limits; 1,705 neurons; the scheduled run still fits the 5,000 cap |
| `PROD_VERIFY_TRIGGER_TOKEN` leaks | 1 extra Prod digest run a day | same; it opens no other route |
| A verification runs while the cron runs | gateway 429s, the scheduled run degrades | Behavior 6 quiet windows and the 60-minute gap |
| `contents: write` in the `promote` job | a tag at a `main` commit | the job runs the workflow from `main` only (`workflow_run`) and checks out a `main` commit |
| An approval given after 30 days | GitHub expires it; nothing deploys | the drift job turns red |
| The `web-dist` artifact expired | the download fails before anything deploys | retention raised from 3 to 30 days |
| A rule misses a boundary change (for example a flag default in a file not listed) | that change promotes without the owner | the `needs-owner` label; Behavior 7 checks and rollback; add the file to `OWNER_RULES` |

No new Cloudflare credential. `CLOUDFLARE_API_TOKEN` already deploys Pages and the Worker;
the rollback uses the same token.

## Owner decisions (needs owner)

- OD1: Amend ADR-0008 and the merge-authority sentence in `workflow.md`. ADR-0008
  rejected "deploy production on every push to main" for lacking an explicit
  promotion point. This spec keeps one: the `production` approval for boundary
  changes, and the record tag for all. Recommendation: accept the amendment in this PR.
- OD2: Agree that a passing promotion inside the boundary deploys Prod without
  the owner, reported afterwards by its tag line. Recommendation: yes.
- OD3: Agree that a red Prod verification rolls back Pages and the Worker
  without the owner (data stays manual). Recommendation: yes; it returns to the
  versions the owner already accepted.
- OD5: The look-before-deploy wait on `production-auto`. Recommendation: 15
  minutes. Every low-risk promotion is that much later, small next to the 6–8
  minutes of CI and the 18.5 hours of today.
- OD6: The notice. Recommendation: one comment per PR of the range from
  `classify` (GitHub emails the participants), plus GitHub's own review
  request for a high-risk promotion. No other service. Alternative: no
  comment, only the run summary; then the owner must watch the Actions tab.
- OD7: Flags (Behavior 13). Recommendation: accept the rules and build them in
  slice 2: Dev on in the feature PR; Prod on only through
  `wrangler.production.jsonc` and the `production` approval; an enable PR
  that changes only Prod `vars` merges without the owner, because its deploy
  still waits for the owner's one approval.
- OD8: Low-risk flags on Prod without the owner. Recommendation: no, not now.
  It conflicts with PR #202's CB6 ("changing Prod behavior needs the
  owner"): turning on a flag changes Prod behavior by definition, and no
  machine rule tells a low-risk flag from another yet. Revisit after some
  months of OD7, with the list of flags that were turned on without incident.
- OD4: Accept that the rollback commands have never run in this repository
  (`wrangler rollback`, the Pages rollback API). Their first run would be
  during a real failure. If one fails, the summary prints the by-hand step.
  Recommendation: accept for this slice; a Dev rollback drill is a follow-up.
  The alternative is to hold `PROD_AUTO_DEPLOY` until that drill exists.

Decided by the agent (owner may override): two environments (`production`,
`production-auto`); one verify run a day; drift limit 3 days; the owner rules
as listed; the digest is the only job with an on-demand run in this slice.

## Operator sequence

Each step is the owner's. Nothing below runs at merge.

1. Merge this PR. Expected: Dev deploys as before; `verify-development` warns
   "DEV_VERIFY_TRIGGER_TOKEN is not set" and passes; `Promote to production`
   runs `classify` only, summary "report only"; the next 01:00 UTC drift job is
   red (31+ days). Prod unchanged.
2. GitHub → Settings → Environments → `production`: add yourself as required
   reviewer; deployment branches: `main` and tags `v*`. From then on a tag
   pushed by hand also waits for your approval. Create
   `production-auto` (New environment) with deployment branch `main` only
   and a wait timer of 15 minutes (OD5); no reviewer. Optional: limit
   `development` to `main`.
3. Create two random tokens (do not reuse `MANUAL_TRIGGER_TOKEN`) and put them:
   - `cd apps/data-publisher-worker && bunx wrangler secret put VERIFY_TRIGGER_TOKEN -c wrangler.development.jsonc` (Dev token);
   - `gh secret set DEV_VERIFY_TRIGGER_TOKEN --env development` (Dev token);
   - `bunx wrangler secret put VERIFY_TRIGGER_TOKEN -c wrangler.production.jsonc` (Prod token);
   - `gh secret set PROD_VERIFY_TRIGGER_TOKEN --env production` and `--env production-auto` (Prod token).
   Expected: the next digest-changing `main` push runs one Dev digest run in `verify-development`.
4. Check that no tag ruleset blocks `github-actions[bot]` from creating `v*` tags.
5. `gh variable set PROD_AUTO_DEPLOY --body true`. Expected: the next green
   `main` push starts a promotion that waits on `production` (this range needs
   the owner). Approve it outside 22:15–00:20 UTC, or it waits for the window to end.
6. After approval, expected within 10 minutes: Prod `/health` components no
   worse than before; Prod `costGuard.status` `ok`; one Prod digest run
   (`digest.lastRun.completedAt` after the deploy, `notTranslated` ≤ 20 %);
   tag `v0.3.10` with the evidence line.

Stop conditions: a red `classify` (no required reviewer) → do step 2; a red
`verify` with Rollback "INCOMPLETE" → follow the by-hand line in the summary;
`undetermined` → read `docs/operations/release.md`, "When a promotion is red".
Turn the whole path off with `gh variable set PROD_AUTO_DEPLOY --body false`.

## Simplification review

1. Question: the 8 gate kinds, `promotion.json` per feature, `policy.json`
   (PR #142) answer no Force in this slice; the owner boundary is 8 path and
   label rules.
2. Delete: no readiness CLI, no soak period, no Pages preview, no Worker
   gradual deploy (a Durable Object Worker gets no version URL, and one
   version per object makes traffic splitting moot), no second CI run on tag.
3. Simplify: the deploy reuses the CI run's `web-dist` artifact; the record
   tag replaces the manual tag; one verify run a day instead of a scheduler.
4. Shorten the cycle: the on-demand run replaces the cron wait (FC5).
5. Automate last: only the steps that survived — classify, verify, rollback, tag, drift.

## Non-goals

- FC2 for data: rolling back R2 pointers stays manual (ADR-0010).
- On-demand runs for jobs other than the digest (add a row to `JOB_PATHS` and a judge).
- Spec 028 signals on Prod; Pages previews on Prod data (report 4.4, 5.3).
- PR #142's readiness checker, 8 gate kinds and `policy.json`; revisit after a few automatic releases.
- Reducing duplicate upstream fetches by Dev and Prod (report 5.4, F4).
