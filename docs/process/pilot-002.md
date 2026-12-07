# Workflow pilot 002: Read-path precompute (Spec 037 and three scan findings)

Status: Proposed 2026-12-07. The pilot starts when the PR that adds this file
merges; results are not yet recorded.

Goal: run one multi-spec topic through the vision-first rules that
`workflow.md` gained on 2026-12-07, and record where they held, where they
failed, and what changed. The read paths are the specimen; the workflow is the
subject. Pilot 001 tested whether a spec, its tests, and a verifier can be
trusted. Pilot 002 tests whether the owner can stop reviewing each spec.

## Hypotheses

| # | Hypothesis | Evidence | Result |
| --- | --- | --- | --- |
| H1 | An acceptor agent can replace the owner's intent review of each spec: its `SA1`–`SA6` record matches what the owner would have decided, and it catches the defect classes of pilot 001 findings 1, 2, and 4 | The owner audits every acceptance record of this pilot after the fact and marks each row agree or disagree | |
| H2 | Escalations are few and each is a real owner decision | Metric M1; the owner marks each `needs-owner` question as needed or avoidable | |
| H3 | Agent-accepted and agent-merged work does not get taken back | Metric M2 | |
| H4 | The discovery loop finds real defects before the owner does | Scan findings later confirmed by a fix PR whose verifier passed, against defects the owner reported first in the same period | |
| H5 | Each lesson lands in a trust layer stronger than a rule file | `Lesson:` lines of the pilot's fix PRs, counted per layer | |
| H6 | The boundary conformance review reports a standing Force at its limit without being told | Positive control: on 2026-12-07 the Prod publisher's `/health` showed `costGuard.status` `tripped`, with `r2StorageBytes` at 184.66% of the included 10 GB and an overage of $0.127 a month. The first scan must report VF1 with these values and ask the owner one D3 question: does VF1 mean the included amounts or the $5 budget | |
| H7 | An expansion of the boundary converges to an implementable standard | VF4 is the test case: every slice P1–P9 has acceptance conditions, and the pilot ends with VF4 having a check (gardening G109) instead of more proposals | |

Pilot 001 concluded that three layers stay, and one of them was the human
intent review: it caught an abstract spec, an over-designed API, and a
table/test drift risk (findings 1, 2, 4). The 2026-12-07 revision removes
that review for specs inside the boundary. H1 tests exactly this conflict. If
H1 fails, the owner's review of each spec comes back.

## Prerequisites

1. The `self-merged` and `needs-owner` labels exist in the repository.
   Without them M1 and M2 cannot be counted.
2. Read-side measurement (see Topic).

## Topic

Owner direction: read paths precompute at publication whatever can be
computed ahead of a request (standing Force VF4 in
[`docs/product/vision.md`](../product/vision.md)). VF4 moves the boundary:
once the owner confirms its wording, it replaces "No new object, no write"
(Spec 030) and Spec 019's rejection of a precomputed object per person. The
owner set it directly, so it needed no expansion proposal, but the pilot
holds it to the same standard (H7).

Every read path that does not precompute breaks VF4. The pilot tracks all of
them as P1–P9, so the weekly scan lists them with this file as their
tracking and asks the owner nothing about them (workflow, Discovery loop).

Source: the data optimization scan of 2026-12-05 (base `main` `d78fa34`),
all of section 1 (read paths). Items 1, 3, and 4 of its top five are the
first slices (P1–P3), and Spec 037 is P4; the remaining read paths follow as
P5–P9. The scan report is not in the repository yet; the baselines the pilot
needs are copied here. Latency figures come from 2–3 anonymous GETs per
endpoint and show magnitude only. Reads are R2 objects per request, cold /
warm isolate.

| Slice | Endpoint | Baseline (2026-12-05, Dev) | Change | Tracking |
| --- | --- | --- | --- | --- |
| P1 | `GET /api/feed` | 2 R2 reads; parses and re-serializes 11.19 MB per request; no `ETag`; first byte after 0.69–0.70 s | The publisher also writes the response body; the Function streams it and answers `If-None-Match` with 304 | No spec yet (gardening G22 covers the response shape, which is out of scope) |
| P2 | `GET /api/search` | 3 + N R2 reads per query (N ≤ 12 shards); parses `terms.json` (593 KB) on every query | Cache `manifest.json` and `terms.json` in the isolate, keyed by `indexRevision` | No spec yet (G48 covers only the latency estimate) |
| P3 | `GET /api/activity` | Cold: 18 R2 reads for a 421-byte response, first byte after 0.97–1.04 s. Warm: 0 reads | The publisher writes one object per project at the end of a publication tick; the Function reads that object | No spec yet |
| P4 | `GET /api/people/:project/:id` | Cold: 17 R2 reads today, 26–28 at 12 months; first byte after 0.8–3.4 s | Read one manifest and one of 64 person shards | Spec 037, PR #200 (joins this pilot as it stands) |
| P5 | `GET /api/detail/:id` | 3 / 2 reads; parses the whole detail map to find one digest; first byte after 0.40–1.10 s | Cache `current.json` in the isolate; later, Feed entries carry the detail digest (changes a Spec 008 rule) | No spec yet |
| P6 | `GET /api/search-detail/:ref` | 3 / 3 reads; parses one shard (about 1.70 MB) to find one group | `detailRef` carries the detail SHA-256 | No spec yet (G37 covers only cache headers) |
| P7 | `GET /api/digest` | 2 / 2 reads; parses 332 KB and strips internal fields per request; first byte after 0.50 s | The digest job also writes the public-fields object | No spec yet |
| P8 | `GET /api/people` and `GET /api/people/:project?q=` (Dev only) | 4 / 0 and 13 / 0 reads | Review ingestion writes one `people-index.json` per project | No spec yet (a Spec 037 non-goal) |
| P9 | publisher `GET /health` | At least 5 R2 reads and 6 Durable Object requests per request; no cache | Cache the assembled body for 30–60 s | No spec yet |

Order: the read-side measurement first, then P1–P4, then P5–P9. The agent
may reorder P5–P9 by measured benefit and records why.

Out of scope: the Feed response shape (gardening G22), the later steps of
`/api/search` (splitting `terms.json` and the shards), and items 2 and 5 of
the scan's top five (digest translator model, R2 retention).

Read-side measurement: Pages Functions do not record R2 reads, parsed bytes,
or time per request today, so the second acceptance check below cannot run.
The first slice adds a counting wrapper around the bucket and a
`server-timing` response header. The P1–P9 baselines are then measured again
with it before any slice changes a read path.

## Acceptance

Each slice passes both checks on Dev, with evidence from a committed command.

1. **Byte-identical response body.** For the same release (P1, P2) or the
   same store snapshot (P3, P4), the SHA-256 of the response body before and
   after the change is equal. P2 compares every query in
   `packages/search/test/fixtures/golden-queries.v2.json`. The check covers
   the body only: P1 adds an `ETag` header and a 304 response, which are new
   behavior with their own acceptance items.
2. **Fewer R2 reads per request.** The count comes from the read-side
   measurement, for a cold and a warm isolate. Targets from the scan: P2 warm
   3 + N → 1 + N; P3 cold 18 → 1; P4 cold 17 → at most 4; P5 warm 2 → 1;
   P6 3 → 2; P8 cold 13 → 1 and 4 → 1; P9 0 reads for a second request
   within 60 s. P1 and P7 are the exception: each reads 2 objects before and
   after, so the target is parsed bytes per request (P1: 11.19 MB → 0; P7:
   332 KB → 0, no `JSON.parse` in the Function).

A slice that cannot keep the body byte-identical stops and escalates: a
changed body is a contract change (CB5).

## Expected escalations

These follow from the rules and are part of what the pilot observes.

- **Storage cost (CB1).** P1, P3, and P4 add precomputed objects. The account
  already stores 18.3 GB against 10 GB included (cost guard `r2StorageBytes`
  at 183%, Prod state `tripped`). Each spec states its added bytes per day and
  per month.
- **A reversed owner decision (SA5).** The later step of P5 changes a Spec
  008 rule, which VF4 does not cover. P3 (Spec 030) and P4 (Spec 019) reverse
  decisions that VF4 replaces, so they escalate under SA5 only while VF4's
  wording is unconfirmed.
- **Expected without escalation.** P2, the first step of P5, and P9 add no
  object, change no contract, and reverse no decision. They are the slices
  where agent acceptance (H1) is expected to pass alone.
- **Spec 037's open Forces (SA3).** FC15 and FC16 in PR #200 wait for the
  owner.
- **Contracts (CB5).** Each new precomputed object needs a schema name and a
  version; Spec 035 (PR #198) does not cover these stores yet.

## Metrics

Both are recorded per week, from the day this file merges until the last
slice is live on Dev. A boundary expansion proposal carries one
`Owner question (CB8):` comment, so M1 counts it as one question.

| ID | Metric | Definition | Source | Result |
| --- | --- | --- | --- | --- |
| M1 | Owner questions per week | Number of comments whose first line starts with `Owner question (`, posted in the week on PRs and issues with the `needs-owner` label. A question asked in a chat counts only after it is copied to the PR, which the escalation format requires | `gh pr list` and `gh issue list` with `--repo unknowntpo/oss-knowledge-base --state all --label needs-owner --json number,comments` | |
| M2 | PR revert rate | Reverted ÷ merged. Merged: PRs with the `self-merged` label merged in the period. Reverted: those PRs later undone by a revert commit or by a PR whose body says `Reverts #<number>`, within 14 days of the merge | `gh pr list --repo unknowntpo/oss-knowledge-base --state merged --label self-merged`, and a search for `Reverts #` | |

Baseline for M1: not measured. Before 2026-12-07 the owner reviewed every
spec, so each of the 7 spec PRs open on that day (#142, #180, #196, #197,
#198, #200, #201) counts as at least one question.

## Findings

(None yet.)

## Conclusion

(Empty until the pilot ends.)
