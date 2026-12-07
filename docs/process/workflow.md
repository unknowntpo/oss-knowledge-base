# Idea-to-production workflow

Status: Pilot (see `pilot-001.md`; the vision-first rules of 2026-12-07 are
under trial in `pilot-002.md`)

Every idea becomes something a machine can judge before AI writes code for it.
The owner aligns on the vision and on the core boundaries. Agents derive specs
from the vision, explore, implement, verify, find defects, and improve this
process. Tests, measurements, and runtime checks decide.

Grounded in the `andrew-arch-skill` methodology (intent → assertion,
documents as control plane) and in this repository's 2026-09 Dev incidents,
where every outage came from an unstated platform budget or an unasserted
failure path.

## Roles and loops

Two loops, after Lauren Tan's published agent workflow
(https://aiidelist.com/blog/lauren-tan-grok-bot-pstack-workflow):

- **Outer loop — what deserves work (owner for the vision, agents below
  it).** The owner writes and changes the [vision](#vision-above-every-spec)
  and decides every [core boundary](#core-boundaries). Agents decide what to
  build inside the vision: they explore, write specs, and accept them under
  [Spec acceptance](#spec-acceptance-agents-accept-exceptions-escalate). The
  owner reads a spec only when it is escalated, and does not review diffs
  line by line.
- **Inner loop — a scoped task becomes a verified change (agents).**
  - The **spec author** explores and writes the spec; the **acceptor**, a
    different agent, accepts it or escalates.
  - The **implementer** turns an accepted spec into the smallest change that
    satisfies it, writes tests first, and reviews its own diff line by line.
  - The **independent verifier** is a different agent — by default a Fable
    agent that may delegate parts of the work to Opus sub-agents and must check
    their evidence — given only the spec and the commit. It reruns every acceptance item
    against the running system, attaches evidence (test output, screenshots,
    captured responses), and records pass, fail, or unverifiable per ID in the
    PR. Any new commit invalidates the verdict and requires a rerun. The one
    exception is a branch update that only merges `main` into a verified head
    without conflicts: it keeps the verdict once CI is green on the new head.
    A merge that resolved conflicts needs the resolved delta re-verified,
    because the resolution is new code nobody verified.
  - **Machines** run CI, traceability, test-plan consistency, and measurements.
  - **Runtime** (health fields, deployed checks) is the final judge.

Keep one intent per PR so a verdict, a revert, or a rollback stays small.

### Core boundaries

The owner decides these. An agent never merges or performs them without the
owner's approval of that specific change. When unsure, treat it as core.

| ID | Core boundary |
| --- | --- |
| CB1 | Cost: a new or raised spend, a new paid meter, or a change that worsens a meter already past its included amount |
| CB2 | Credentials and permissions |
| CB3 | Public surfaces: a new public URL or site, making data public, a new external integration |
| CB4 | Irreversible operations, deletion included |
| CB5 | Data formats or contracts read by others |
| CB6 | Production deploys and release tags |
| CB7 | ADRs (a choice that crosses features) |
| CB8 | The vision, this workflow, merge authority, and the constitution, even when the PR changes only Markdown (the constitution also needs its own ADR) |

"New intent or product behavior" is no longer core by itself (owner decision
2026-12-07). It is core only when it falls outside the vision, needs a new
taste judgment, or touches CB1–CB8; Spec acceptance decides that per spec.

### Merge authority

Changes that touch no core boundary merge without the owner once gates are
green and the verifier passed the final commit. The merging agent adds the
`self-merged` label and reports each merge to the owner afterwards in one
line: PR number, intent, and the evidence link. A PR that changes only
Markdown documentation (`docs/**`, `*.md`) needs green gates but no
independent verifier, with two exceptions: a PR that adds a spec or changes
a spec's Intent, Forces, Behavior, or Acceptance needs the Spec acceptance
record, and a CB8 PR needs the owner. A `Status:` change, a removed
`[pending]` tag, and a regenerated test plan need no record.

Low-risk, easily reverted PRs also merge without a human once gates are green
and the verifier passed, even when they add small behavior or acceptance IDs to
an existing spec (a UI fix, a diagram or copy on an existing page; #120, #121).
All must hold: reverting the merge commit fully restores the previous state
(an auto-deploy on merge redeploys it); no data format, contract, migration or
persisted state change; no credential, permission or cost change; no new public
URL, newly public data or external integration; no Prod release tag or manual
Prod deploy; one small intent. Such a PR needs no Spec acceptance record; its
verifier checks the conditions. If any condition fails, or when unsure, the
change goes through Spec acceptance, which escalates it when it touches a
core boundary.

A public surface needs the human's explicit approval of that specific
publication even after the PR passed verification, because a passing verdict
says the change works, not that it should be public (#66; the agent harness
also blocks it).

## Stages

| Stage | Owner | Artifact | Exit check |
| --- | --- | --- | --- |
| 0. Vision | Owner | `docs/product/vision.md`: direction, standing Forces, success metrics | Every standing Force has an ID and a source |
| 1. Intent | Agent, from the vision | Spec: problem, user, observable outcome, non-goals | Outcome is observable; the spec names the vision part it serves |
| 2. Assertions | Agent; a second agent accepts ([Spec acceptance](#spec-acceptance-agents-accept-exceptions-escalate)) | Numbered acceptance items in the spec | Every item names precondition, action, observable result, evidence; acceptance record posted |
| 3. Decision | Agent lists alternatives; owner decides an ADR (CB7) | ADR when the choice crosses features | Alternatives judged against the spec's Forces, consequences, revisit trigger |
| 4. Slice | AI | Smallest end-to-end change; tests first | Each new test was seen failing before the fix |
| 5. Gates | Machine; verifier with the verification kit | Local checks → CI → Dev → Prod | `bun run check:traceability` and CI green; deployed E2E green |
| 6. Runtime | Machine; alerts to human | Health fields, freshness, run evidence | A violated assertion is visible without manual tailing |

When runtime behavior contradicts an assertion, change the spec first, then
the code.

## Vision (above every spec)

The vision is the only artifact the owner writes from a blank page. It lives
in [`docs/product/vision.md`](../product/vision.md) and holds three things:

- **Direction:** who the product serves and what it becomes.
- **Standing Forces:** the few long-lived limits that every spec inherits,
  such as a cost ceiling, privacy, and what may be public. Each has an ID
  (`VF1`, …) and a source (owner quote with date, or a spec decision).
- **Success metrics:** observable values that say the direction is being
  met.

Rules:

- Only the owner changes the vision (CB8). An agent may propose a change in a
  PR; it never merges one.
- Every new spec has a `Vision:` header line that names the vision section or
  `VF` IDs it serves. A spec that cannot name one is outside the vision and is
  escalated.
- A spec inherits every standing Force. Its Forces table lists a `VF` only
  when the design trades against it.
- Specs whose PR opened before this rule merged need no `Vision:` line.

## Exploration (before stage 1)

Agents do use-case exploration, user interviews, and solution comparison with
the `pattern-language` model. The owner does not take part unless asked
through a Force.

- Output: the spec's Evidence, Example, Forces table, and Solution Space. No
  separate exploration document is required.
- Every claim about a user or a use case cites its source: a captured
  response or `/health` value with its time, a public community thread, or an
  interview note with its date. A claim without a source is marked
  `hypothesis`.
- A Force the agent cannot settle from the vision, a written rule, or
  evidence gets `needs owner: <one question>` in its Source cell. The owner
  answers only those. The agent records the answer as an owner quote with its
  date and removes the marker.

## Spec acceptance (agents accept; exceptions escalate)

A spec inside the vision that touches no core boundary is accepted by an
agent, not by the owner (owner decision 2026-12-07).

- **Who decides:** an acceptor agent that did not write the spec. It gets
  the spec PR, the vision, this file, and read access to the repository for
  earlier specs and ADRs (SA5). It does not get the author's reasoning. The
  author never accepts its own spec.
- **Evidence:** the acceptor posts an acceptance record as a PR comment: one
  row per condition below, with `yes` or `no` and the spec line or Force ID
  that supports the answer. A new commit to the spec invalidates the record.
- **Decision:** when every row is `no`, the acceptor's record accepts the
  spec; the PR merges under Merge authority and implementation may start.
  When any row is `yes`, the agent escalates and nothing merges.

| ID | Escalate when |
| --- | --- |
| SA1 | The spec has no `Vision:` line, or its Intent does not follow from the part it names |
| SA2 | Two Forces conflict and no written rule or standing Force says which one wins |
| SA3 | A Force is still marked `needs owner`, or the design rests on a new taste judgment with no written source |
| SA4 | The design touches a core boundary (CB1–CB8) |
| SA5 | The spec reverses a decision that an earlier spec or ADR records as the owner's |
| SA6 | The acceptor cannot answer one of SA1–SA5 from the spec text |

The acceptor also checks the stage 2 exit checks (Example on real data,
Forces answered, simplification review, required assertion classes). A
failure there goes back to the author, not to the owner.

**Escalation format.** One escalation asks one question. It names the row
(`SA2`, `CB1`, …), gives the options with the Forces each one trades, and
states the agent's recommendation. Each question is one PR or issue comment
whose first line is `Owner question (<row>):`, and that PR or issue gets the
`needs-owner` label, so questions per week can be counted. A question asked
in a chat is copied to the PR in the same form. Work that does not depend on
the answer continues.

## Forces (約束) (stage 2, before the simplification review)

A Force (約束) is one pressure the design must answer: a hard limit, a quality
the owner wants, an owner taste, or an assumption. The method is the
`pattern-language` model: Context → Forces → Problem → Solution. Its main use
here is taste. "No orange in charts" and "no colored accent stripe on a card"
were owner judgments (2026-10-16 and 2026-10-27) that no rule held until a
review rejected a design. A Force with an ID and
a source turns a taste into a rule that a reviewer and a test can check.

- Purpose: the owner and the AI align on the goal by discussing only the
  Forces that matter most; the AI decides the rest (owner decision
  2026-11-16).
- The AI drafts the Force list and marks the few that need the owner with
  `needs owner: <one question>` (see [Exploration](#exploration-before-stage-1)).
  The owner answers only those and does not start from a blank page. This
  differs from the `pattern-language` skill's practice mode, where the user
  writes Forces first.
- Each spec has a `## Forces (約束)` table: ID (`FC1`, …), the Force in one
  sentence, its kind, its source (owner quote with date, measurement,
  incident, platform limit), and the Forces it conflicts with. Mark
  hypotheses.
- Keep conflicting Forces apart and name the conflict. Do not merge them into
  one score that hides the tension.
- State the Problem so a design can pass or fail against the Forces.
- List the Solution Space: the null design and at least one materially
  different alternative, each with the Forces it satisfies, trades, or
  worsens. Name a Pattern only when the structure recurs.
- Each Behavior rule cites the Force IDs it answers. Each Force is answered
  by a rule, deferred as a Non-goal, or accepted as a cost.
- A taste Force that recurs across specs moves to a stronger trust layer (a
  design token, a lint rule, a test row) and to the repo's written rules. It is not
  argued again in each spec.
- Not gate-checked: `check:traceability` reads only `## Acceptance`, so `FC`
  IDs never count as acceptance IDs. The verifier checks the Force citations.
- Specs whose PR opened before this rule merged need no Forces table.

## Simplification review (stage 2, before any design is accepted)

Apply these in order; a later step never compensates for skipping an earlier
one. Adapted from Elon Musk's five-step engineering process.

1. **Question every requirement.** Each field, component, and acceptance item
   names who needs it and why, and the Force ID it answers. "The AI added it"
   is not an owner; an item that answers no Force is a delete candidate.
2. **Delete.** Remove every field, component, or step that cannot justify
   itself, including ones that already exist upstream (reuse a value already
   in the response instead of adding a new one). If nothing deleted ever has
   to be added back, the review was not aggressive enough.
3. **Simplify.** Only what survived deletion is simplified or optimized.
4. **Shorten the cycle.** Make the remaining loop faster to verify (smaller
   tests, faster feedback), not just faster to run.
5. **Automate last.** Add scripts, gates, or AI automation only for steps that
   survived 1–4.

Ground every review in a worked example on real data (the spec's `Example`
section); abstract descriptions hide which values actually exist.

## Naming (stage 2, for every new name)

Name a job, module, route, flag or package by the output it produces (its
scope), not by the source it reads. A name is the human's main way to keep the
scope in view when code arrives faster than it can be read (owner decision
2026-10-26). The `kip-pages` job only extracts KIP authors and the `JIRA:`
field from cwiki into `internal/kips/v1/`, but its name suggests that it
indexes every KIP page and its details; `kip-authors` states the scope.

- A spec or PR that proposes a new name uses `<thing>-<output>`.
- When a name could suggest a broader scope than its output, the spec records
  that in its decisions.

## Required assertion classes

A spec is incomplete until it states, or explicitly marks not applicable:

- **Behavior** — the happy path.
- **Failure and retry** — at least as many items as the happy path: partial
  failure, retries, repeated input, and what a crash leaves behind.
- **Budget** — the platform limits the change runs under (memory, wall time,
  request count, payload size, cost), each with a measured value and a
  committed command that measures it.
- **Observability** — how a violation shows up after deployment.

## Traceability

Acceptance IDs (`M4`, `F2`, …) are the join key:

```text
spec acceptance ID → test name containing the ID → PR description → runtime check
```

A spec's test plan is generated, not hand-written: rows live in a case file
that the unit tests iterate with `test.each`, and `bun run docs:test-plan`
renders them between `<!-- test-plan:start <case file> -->` and
`<!-- test-plan:end -->` in the spec. `bun run check:test-plan` fails when the
table and the case file disagree, so the table a human reviews is always the
data the tests run. Step-based scenarios stay as named E2E tests and take
their expected texts from the same case file.

The `## Test plan` section states its scope before the generated table: each
test file that reads the case file, and what that file exercises — for a unit
test, the functions or module it calls; for an E2E test, the page and the
behavior it checks. Without it a reader cannot tell whether the rows test one
function or the whole page (owner decision 2026-10-27; Spec 010 is the worked
example). No gate checks this paragraph yet; review it with the spec.

`bun run check:traceability` fails when an acceptance ID in a spec marked
`Traceability: enforced` has no test whose name contains it. Items verified
only by deployment or measurement are tagged `[deploy]` or `[measure]` and are
listed in the PR instead.

Items for a planned later slice are tagged `[pending]`, and their case-file
markers end with ` [pending]`. The gate lists them without failing. It fails
when a pending item already has a test (a stale tag), or when the spec's
Status starts with "Implemented" (ai-sdd-workflow: each slice removes its own
`[pending]` tags). A malformed marker or tag, more than one tag on an item, or an
acceptance bullet the parser cannot read also fails the gate.

## Trust layers

Agents copy what they see, so trust comes from the environment, not from
reviewing more output (Lauren Tan, "Run a Michelin kitchen, not a code
factory",
https://agile3uncles.com/2026/10/05/run-a-michelin-kitchen-not-a-code-factory/). Layers, strongest first: structure (types, schemas) → static
checks (CI gates) → tests and measurements → rules (this file) → automated
review (the verifier) → skills → human review.

**Move each lesson to the strongest layer that can hold it.** When a
verifier, an incident, or a human finds a defect, fix the instance, then add
the type, gate, or test row that stops it recurring, and name that layer in
the PR. A note in a rule file is the last resort.

### Process self-improvement

- **Per finding (who: the agent that fixes it).** Every PR that fixes an
  incident, a verifier finding, or a discovery-scan finding has one line in
  its body: `Lesson: <layer> — <file or gate>`, or `Lesson: none — <reason>`.
  The verifier fails the PR when the line is missing, and when the layer is
  "rules" while a type, gate, or test row could hold the lesson.
- **Periodic revision (who: an agent proposes, the owner decides).** At the
  end of each pilot, and at least once a month, an agent reads the `Lesson:`
  lines, the reverted PRs, and the `needs-owner` questions since the last
  revision. It opens one PR against this file. Each proposed rule cites the
  finding that motivates it. Each rule that no finding used in the period is
  a delete candidate. The PR is CB8: the owner reviews its intent.

## Verification kit

Verifiers do not rebuild a harness per PR. The repository keeps:

- [`docs/feature-map.md`](../feature-map.md): routes, APIs, stable selectors,
  data sources, environment URLs, and the acceptance IDs covering each.
  Update it in the PR that changes behavior.
- `bun run verify:ui` (viewport, locale, controlled clock → screenshots and
  element states as JSON) and `bun run verify:health` (publisher `/health`
  against `/api/feed`), for `--target local`, `dev` or `prod`. Read-only; they never
  call the publisher's `/run`.
  Dev Pages is public today; if Cloudflare Access is turned on for it, set
  `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` first (see
  [Dev access](../feature-map.md#dev-access-cloudflare-access)).

The verifier uses the kit first. When it needs a missing capability, it adds
the command or map entry and lists it in its report.

- **Test external assumptions directly.** The verifier may make read-only
  calls to public external APIs to check an assumption the code depends on,
  and lists every call it made; fixtures only repeat what the implementer
  believed (#72: GitHub returned 422 at page 15, which exposed a permanent
  stall in the daily paging).
- **Cost-bearing changes get a worst-case number.** For paid APIs, Workers AI
  neurons, R2 or other storage operations, or anything with a free tier, the
  verifier enumerates every path that can overshoot and states a concrete
  worst case per day and per month against the free allowance; "cap
  enforced" is not a verdict (#68: a mid-run crash lost unrecorded spend,
  fixed by reserving before each call).

## Merging, enabling, operating

- **Merge one PR at a time.** With several open, order them by dependency and
  conflict surface (#67 → #69 → #70). When a PR is BEHIND, merge `main` into
  its branch (no rebase, no force-push), wait for CI on the new head, then
  merge with `gh pr merge --match-head-commit <full sha>`, so a head pushed
  after the check cannot slip in. Re-verification follows the exception in
  [Roles and loops](#roles-and-loops).
- **Reserve sequential numbers up front.** Gardening `G` numbers, spec
  numbers, and acceptance prefixes collide across concurrent PRs (#66 and #68
  both took G67). When briefing parallel agents, assign each its numbers;
  otherwise the later-merging PR renumbers.
- **Stacked PRs say so.** When PR B contains PR A's commits, both bodies state
  it; merge A first, then merge `main` into B, so B's diff shows only its own
  change (#71 → #72).
- **Separate merge from enable.** New behavior ships behind a flag that is
  off in every environment, so the merge PR changes nothing at runtime; a
  second small PR per environment turns it on with its own operator sequence
  (#70 merged off, #71 enabled on Dev only). Otherwise a rollback needs a
  revert of the whole feature.
- **Write the operator sequence before merging.** Every PR that changes
  runtime behavior on deploy includes a post-merge sequence: ordered steps,
  the exact `/health` values expected after each step, stop and rollback
  conditions, and timing windows to avoid (#68: a dry run before the daily
  cron; #71: two real runs before the #72 backfill). Without it the operator
  learns the expected state from the incident.

## Discovery loop

Agents find defects and improvements; the owner does not have to notice them
first (owner decision 2026-12-07). The 2026-12-05 data optimization scan
(base `d78fa34`) is the worked example: it found a zh-Hant digest that had
carried no translation since 2026-11-20 while every `/health` signal was
`ok`.

- **Who and when:** a scan agent, once a week, and after every Prod release
  tag. The coordinating agent schedules it; the owner does not start it. The
  first report is due within 8 days after this rule merges. The cadence is a
  starting value; the periodic revision adjusts it.
- **What it reads:** runtime signals (`/health` on Dev and Prod, `signals`,
  job records), data quality (served responses against their contracts and
  against what a reader should see), and read paths (R2 reads, parsed bytes,
  and latency per request).
- **Limits:** read-only. Anonymous GETs to public endpoints and reads of the
  repository only. It never calls the publisher's `/run`, and never calls an
  endpoint that spends a metered budget (for example `/api/search`, which
  moves the query gate and may spend Workers AI neurons) without the owner's
  approval.
- **Report:** one Markdown file per scan under `docs/process/scans/`, named
  by date, opened as a PR. Each finding has: location (file and line),
  current state labelled `observed`, `derived`, or `hypothesis`, a success
  condition a test or command can check, existing tracking (spec, gardening
  ID, or none), and its class from the table below. The report ends with
  what it did not cover.
- **Evidence that the loop runs:** the newest file in `docs/process/scans/`
  is at most 8 days old.

| Class | Condition | Action | Who decides |
| --- | --- | --- | --- |
| D1 | Restores behavior an accepted spec already states, or meets every low-risk condition under Merge authority | Open the fix PR directly; verifier and gates as usual | Agent |
| D2 | Needs new or changed spec'd behavior, inside the vision, no core boundary | Write the spec; Spec acceptance | Agent |
| D3 | Touches a core boundary, or reverses a recorded owner decision | Escalate one question with a recommendation | Owner |
| D4 | Not worth fixing now | Add a gardening entry with its source | Agent |

The scan agent assigns the class and states the condition it matched. The
verifier of a D1 fix PR re-checks the class and fails the PR when the change
is D2 or D3.

## Gardening

Agents replicate existing workarounds, so debt spreads.
[`docs/gardening.md`](../gardening.md) lists known workarounds, stale copy,
follow-ups recorded as non-goals, and test gaps, each with its source and the
trust layer its fix belongs in. No new workaround or follow-up lands without
an entry. A gardener pass (human or agent) fixes or deletes items and removes
them from the list; prefer deleting a workaround to explaining it.

## Evidence rules

- A test proves an assertion only after it was observed failing without the
  change (record the failing command or a mutation result).
- An AI "done" or "LGTM" is not evidence. A merge needs the implementer's
  line-by-line self-review, green gates, and the independent verifier's
  per-ID verdict with evidence on the final commit.
- A spec is accepted only by an acceptance record with one row per `SA` ID on
  the spec's final commit. An acceptor's "looks fine" is not a record.
- Deployment evidence names the environment, the commit, and the observed
  values.
