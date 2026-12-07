# Product Vision

## Intent

Turn discussions across open-source communities into a browsable,
evidence-backed knowledge network. A user should be able to follow a technical
decision across proposal pages, issue trackers, mailing lists, and code review
without already knowing where each community stores its history.

## Initial audience

- contributors learning why a design changed;
- maintainers reconstructing prior decisions;
- engineers preparing for data-platform and distributed-systems interviews;
- researchers exploring contributor, topic, and decision flows.

## Product shape

The product is a continuously updated community knowledge base with two primary
entry points: cross-source search and a shared, non-personalized activity feed.
The feed presents latest or globally active discussion topics from public
community events; it does not require user tracking or preference data.

Each feed and search item preserves the original author, time, source, and link.
Opening a FeedEntry loads a FeedDetail that organizes those records into a
timeline without hiding the underlying evidence.

Kafka is the first community profile and validation corpus. Flink and Spark are
the next expected communities; the product and domain model are not
Kafka-specific.

Each project profile declares its own source instances, artifact types, and
status policy. Jira, a proposal wiki, and a mailing list are optional. A
GitHub-only project may derive its visible status from pull-request state and
merge events without introducing GitHub-specific branches into the core.

Product interfaces follow the self-explanatory and localization rules in
[Interface Principles](interface-principles.md).

## Standing Forces

Long-lived limits that every spec inherits. Together with the direction
above and the core boundaries, they form
[the boundary](../process/workflow.md#the-boundary). Only the owner adds or
changes a row; an agent proposes one through a
[boundary expansion](../process/workflow.md#boundary-expansion). The
[constitution](../constitution.md) holds the engineering principles; this
table holds the owner's product limits. Check: what the weekly scan runs to
see whether the system still keeps the Force.

| ID | Standing Force | Source | Check |
| --- | --- | --- | --- |
| VF1 | Cloud spend stays inside the plan's included amounts; overage is judged against a budget of $5 a month | Owner decision 2026-10-21 (Spec 026) | `costGuard` in the Prod publisher's `/health`. Broken when `status` is `tripped`. Owner to confirm what `tripped` should mean: on 2026-12-07 it was `tripped` because `r2StorageBytes` was at 184.66% of the included 10 GB, while the overage was $0.127 a month, inside the $5 budget |
| VF2 | Nothing becomes public without the owner's approval of that specific publication | #66; workflow CB3 | None yet (gardening G109) |
| VF3 | Privacy: what personal data may be stored, derived, and shown | Owner to fill. Open work: Spec 036 (PR #196), Spec 019 decision 8 (PR #180) | None yet (gardening G109) |
| VF4 | Read paths precompute at publication whatever can be computed ahead of a request | Recorded in the 2026-12-05 data optimization scan; owner to confirm the wording | None yet; needs the read-side measurement of pilot 002 (gardening G109) |

## Success metrics

Owner to fill: the observable values that say the direction is being met
(for example a reader-facing latency, a freshness bound, a coverage count).
Until then, agents use the Success signals below and the budgets in each
spec.

## Success signals

The first release succeeds when a user can enter a KIP identifier and:

1. see linked KIP, Jira, discussion, vote, and GitHub activity in one timeline;
2. verify every item and generated claim against its source;
3. reproduce the same deterministic timeline by replaying its events;
4. browse the timeline even when all LLM functionality is disabled.

Personalized recommendations, contributor ranking, and cross-project discovery
are later capabilities. They must be built from the same evidence-backed core.
