// Spec 031: the pure rules of the automatic Prod promotion (scripts/release/promotion.ts) and the shape of the
// workflows that run them (.github/workflows/promote-production.yml, ci.yml). No network, no git.
import { describe, expect, test } from "bun:test";
import {
  affectedJobs, classify, environmentGuard, promotionComment, promotionSummary, PROMOTION_MARKER, cronMinuteOfDay, drift, evidenceLine, judgeBeforeAfter, judgeComponents, judgeDigest, leadTimeRows,
  newestTag, nextPatchTag, ordering, OWNER_RULES, parseNameStatus, rollbackTargets, uncoveredCrons, verifyDigestRun, windowEnd, worst,
  type Finding, type JobVerifyDeps, type Window,
} from "../release/promotion";
import { testPlanRows } from "./prod-promotion.cases";

const read = (path: string) => Bun.file(new URL(`../../${path}`, import.meta.url)).text();
const jsonc = async (path: string) => JSON.parse((await read(path)).replace(/^\s*\/\/.*$/gmu, "")) as { triggers?: { crons?: string[] }; vars?: Record<string, string> };
const windowsFile = async () => JSON.parse(await read("docs/process/deploy-windows.json")) as { production: { deploy: Window[] }; development: { digestOnDemand: Window[] } };

describe("Spec 031 classification", () => {
  test.each(testPlanRows)("$id: $case", (row) => {
    const changes = row.changes.split("; ").map((entry) => { const [status, path] = entry.split(" "); return { status: status!, path: path! }; });
    const labels = row.labels === null ? null : row.labels === "none" ? [] : [row.labels];
    const result = classify(changes, labels);
    expect(result.deploy).toBe(row.deploy);
    expect(result.needsOwner).toBe(row.owner);
    const rules = result.reasons.map((reason) => reason.split(":")[0]).join(", ");
    expect(rules === "" ? "—" : rules).toBe(row.rule);
    const jobs = affectedJobs(changes).join(", ");
    expect(jobs === "" ? "—" : jobs).toBe(row.jobs);
  });

  test("PP3: every owner rule says which owner-boundary item it stands for, and the ids are unique", () => {
    expect(new Set(OWNER_RULES.map((rule) => rule.id)).size).toBe(OWNER_RULES.length);
    for (const rule of OWNER_RULES) expect(rule.asks.length).toBeGreaterThan(10);
  });

  test("PP3: git diff --name-status output parses, a tab inside a path kept", () => {
    expect(parseNameStatus("M\tapps/web/src/App.vue\nA\tapps/web/functions/api/x.ts\n\n")).toEqual([
      { status: "M", path: "apps/web/src/App.vue" }, { status: "A", path: "apps/web/functions/api/x.ts" },
    ]);
  });
});

describe("Spec 031 environment guard", () => {
  const reviewers = { protection_rules: [{ type: "wait_timer", wait_timer: 0 }, { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "owner" } }] }] };
  const timer = (minutes: number) => ({ protection_rules: [{ type: "wait_timer", wait_timer: minutes }, { type: "branch_policy" }] });
  test("PP4: a deploy that needs the owner starts only when production requires a reviewer; it fails closed", () => {
    expect(environmentGuard(true, { production: reviewers, productionAuto: null }).ok).toBe(true);
    for (const production of [{ protection_rules: [] }, { protection_rules: [{ type: "required_reviewers", reviewers: [] }] }, { protection_rules: [{ type: "branch_policy" }] }, null, { message: "Not Found" }]) {
      expect(environmentGuard(true, { production, productionAuto: timer(15) }).ok).toBe(false);
    }
  });

  test("PP4: any other deploy starts only when production-auto has a wait timer, so the owner can look first; it fails closed", () => {
    expect(environmentGuard(false, { production: null, productionAuto: timer(15) })).toEqual({ ok: true, reason: "the production-auto environment waits 15 min" });
    for (const productionAuto of [timer(0), { protection_rules: [] }, null, { message: "Not Found" }]) {
      expect(environmentGuard(false, { production: reviewers, productionAuto }).ok).toBe(false);
    }
  });
});

describe("Spec 031 ordering", () => {
  test("PP6: a promotion only moves Prod forward; a superseded candidate stops", () => {
    expect(ordering({ headIsOnMain: true, tagIsAncestorOfHead: true, headEqualsTag: false }).proceed).toBe(true);
    expect(ordering({ headIsOnMain: false, tagIsAncestorOfHead: true, headEqualsTag: false })).toEqual({ proceed: false, reason: "the candidate is not reachable from origin/main" });
    expect(ordering({ headIsOnMain: true, tagIsAncestorOfHead: true, headEqualsTag: true }).proceed).toBe(false);
    // An approval given after the owner tagged a newer commit by hand must not deploy older code.
    expect(ordering({ headIsOnMain: true, tagIsAncestorOfHead: false, headEqualsTag: false }).reason).toContain("superseded");
  });

  test("PP6: the newest tag is chosen by version, not by name order; other tags are ignored", () => {
    expect(newestTag(["v0.3.9", "v0.3.10", "v0.10.0-rc1", "v0.2.0", "latest"])).toBe("v0.3.10");
    expect(newestTag(["latest"])).toBeNull();
  });
});

describe("Spec 031 windows", () => {
  const windows: Window[] = [{ name: "nightly", from: "22:15", to: "00:20", reason: "test" }, { name: "noon", from: "12:00", to: "12:30", reason: "test" }];
  test("PP7: inside a window the deploy waits until its end, past midnight too; outside it does not wait", () => {
    expect(windowEnd(new Date("2026-12-07T22:15:00Z"), windows)?.toISOString()).toBe("2026-12-08T00:20:00.000Z");
    expect(windowEnd(new Date("2026-12-08T00:10:00Z"), windows)?.toISOString()).toBe("2026-12-08T00:20:00.000Z");
    expect(windowEnd(new Date("2026-12-07T12:29:59Z"), windows)?.toISOString()).toBe("2026-12-07T12:30:00.000Z");
    expect(windowEnd(new Date("2026-12-08T00:20:00Z"), windows)).toBeNull();
    expect(windowEnd(new Date("2026-12-07T22:14:00Z"), windows)).toBeNull();
    expect(() => windowEnd(new Date(), [{ name: "bad", from: "24:00", to: "01:00", reason: "" }])).toThrow("not an HH:MM time");
  });

  test("PP8: every Prod cron is 20 min inside a deploy window, and each digest cron 60 min inside its on-demand quiet window", async () => {
    const file = await windowsFile();
    const prod = await jsonc("apps/data-publisher-worker/wrangler.production.jsonc");
    const dev = await jsonc("apps/data-publisher-worker/wrangler.development.jsonc");
    expect(prod.triggers?.crons?.length).toBeGreaterThan(0);
    expect(uncoveredCrons(prod.triggers!.crons!, file.production.deploy, 20, 20)).toEqual([]);
    // The Prod verification may start one digest run after a deploy; the gateway allows 60 requests an hour.
    expect(uncoveredCrons([prod.vars!.DIGEST_CRON!], file.production.deploy, 60, 60)).toEqual([]);
    expect(uncoveredCrons([dev.vars!.DIGEST_CRON!], file.development.digestOnDemand, 60, 60)).toEqual([]);
    // Positive control: a new cron outside the windows is reported, and a non-daily cron fails the test.
    expect(uncoveredCrons(["0 12 * * *", "10 22 * * *"], file.production.deploy, 20, 20)).toEqual(["0 12 * * *", "10 22 * * *"]);
    expect(() => cronMinuteOfDay("*/15 * * * *")).toThrow("not a daily cron");
  });
});

const run = (overrides: Record<string, unknown> = {}) => ({
  ok: true, dryRun: false, completedAt: "2026-12-07T05:00:00.000Z", durationMs: 180_000, notTranslated: 3, translatable: 41, modelErrors: 8, ...overrides,
});
const zh = { status: 200, text: '{"locale":"zh-Hant","summary":"本週 Kafka 社群討論"}' };
const verdicts = (findings: readonly Finding[]) => Object.fromEntries(findings.map((finding) => [finding.check, finding.verdict]));

describe("Spec 031 digest verification", () => {
  test("PP9: a real run that translated is a pass; model errors that were retried are not judged", () => {
    const findings = judgeDigest(run(), zh);
    expect(verdicts(findings)).toEqual({ "digest.lastRun": "pass", "digest.translation": "pass", "digest.zh-Hant": "pass" });
    expect(worst(findings)).toBe("pass");
  });

  test("PP9: a failed or dry run, a translation gap over 20 %, or a zh-Hant digest without Han characters is a regression", () => {
    expect(worst(judgeDigest(run({ ok: false, error: "model" }), zh))).toBe("regressed");
    expect(worst(judgeDigest(run({ dryRun: true }), zh))).toBe("regressed");
    // #203's incident: the stopped model left every item untranslated, and the zh-Hant page showed English.
    expect(verdicts(judgeDigest(run({ notTranslated: 41 }), zh))["digest.translation"]).toBe("regressed");
    expect(verdicts(judgeDigest(run({ notTranslated: 9 }), zh))["digest.translation"]).toBe("regressed");
    expect(verdicts(judgeDigest(run({ notTranslated: 8 }), zh))["digest.translation"]).toBe("pass");
    expect(verdicts(judgeDigest(run(), { status: 200, text: '{"summary":"This week in Kafka"}' }))["digest.zh-Hant"]).toBe("regressed");
    expect(verdicts(judgeDigest(run(), { status: 503, text: "" }))["digest.zh-Hant"]).toBe("regressed");
    expect(verdicts(judgeDigest(run(), null))["digest.zh-Hant"]).toBe("regressed");
  });

  test("PP9: a run cut short by the daily neuron cap is undetermined, not a pass", () => {
    expect(worst(judgeDigest(run({ limited: true }), zh))).toBe("undetermined");
  });
});

/** A fake Worker and clock for verifyDigestRun: `answers` are the POST /digest/run answers in order. */
function fakeWorker(input: { lastRun: unknown; answers?: { status: number; body: unknown }[]; quietUntil?: (at: Date) => Date | null; enabled?: boolean; runFor?: number }) {
  let clock = Date.parse("2026-12-07T04:55:00Z");
  let lastRun = input.lastRun;
  let requestedAt: number | null = null;
  const posts: number[] = [];
  const deps: JobVerifyDeps = {
    health: async () => {
      if (requestedAt !== null && clock >= requestedAt + (input.runFor ?? 120_000)) {
        lastRun = run({ completedAt: new Date(clock).toISOString(), durationMs: clock - requestedAt });
        requestedAt = null;
      }
      return { digest: { enabled: input.enabled ?? true, running: requestedAt !== null, scheduled: false, lastRun } };
    },
    trigger: async () => {
      posts.push(clock);
      const answer = input.answers?.shift() ?? { status: 202, body: { ok: true, scheduled: true } };
      if (answer.status === 202) requestedAt = clock;
      return answer;
    },
    zhDigest: async () => zh,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    quietUntil: input.quietUntil ?? (() => null),
  };
  return { deps, posts, at: () => clock };
}
const options = { since: Date.parse("2026-12-07T04:54:00Z"), timeoutMs: 150 * 60_000, pollMs: 20_000 };

describe("Spec 031 on-demand run", () => {
  test("PP10: with no run of the deployed code yet, one run is requested and judged; a second request is never sent", async () => {
    const worker = fakeWorker({ lastRun: run({ completedAt: "2026-12-06T22:49:00.000Z" }) });
    const findings = await verifyDigestRun(worker.deps, options);
    expect(worker.posts).toHaveLength(1);
    expect(worst(findings)).toBe("pass");
    expect(findings[0]!.detail).toBe("the requested run completed");
  });

  test("PP10: a run that started after the deploy (the cron, an earlier verification) is used without a request", async () => {
    const worker = fakeWorker({ lastRun: run({ completedAt: "2026-12-07T05:00:00.000Z", durationMs: 180_000 }) });
    expect(worst(await verifyDigestRun(worker.deps, options))).toBe("pass");
    expect(worker.posts).toEqual([]);
  });

  test("PP10: inside the quiet window no request is sent until the window ends", async () => {
    const end = Date.parse("2026-12-07T05:30:00Z");
    const worker = fakeWorker({ lastRun: run({ completedAt: "2026-12-06T22:49:00.000Z" }), quietUntil: (at) => (at.getTime() < end ? new Date(end) : null) });
    expect(worst(await verifyDigestRun(worker.deps, options))).toBe("pass");
    expect(worker.posts).toHaveLength(1);
    expect(worker.posts[0]!).toBeGreaterThanOrEqual(end);
  });

  test("PP10: every refusal ends in a stated verdict; none is a pass except a digest that is off", async () => {
    const lastRun = run({ completedAt: "2026-12-06T22:49:00.000Z" });
    const verdictOf = async (answer: { status: number; body: unknown }) => {
      const findings = await verifyDigestRun(fakeWorker({ lastRun, answers: [answer] }).deps, options);
      return `${findings[0]!.verdict}: ${findings[0]!.detail}`;
    };
    expect(await verdictOf({ status: 401, body: null })).toStartWith("undetermined: the Worker did not accept the verify token");
    expect(await verdictOf({ status: 503, body: { ok: false, skipped: "cost-guard" } })).toBe("undetermined: the cost guard refused the run");
    expect(await verdictOf({ status: 409, body: { ok: false, skipped: "verify-daily-limit" } })).toStartWith("undetermined: the verify token's daily run limit");
    expect(await verdictOf({ status: 409, body: { ok: false, skipped: "verify-too-soon", retryAfter: "2026-12-07T09:00:00.000Z" } })).toStartWith("undetermined: refused as too soon");
    expect(await verdictOf({ status: 500, body: null })).toBe("undetermined: POST /digest/run answered 500");
    expect(await verdictOf({ status: 403, body: { ok: false, disabled: true } })).toStartWith("pass: the digest is off");
  });

  test("PP10: too soon with a retry time inside the limit waits for it, then runs once", async () => {
    const retry = "2026-12-07T05:40:00.000Z";
    const worker = fakeWorker({ lastRun: run({ completedAt: "2026-12-06T22:49:00.000Z" }), answers: [{ status: 409, body: { ok: false, skipped: "verify-too-soon", retryAfter: retry } }] });
    expect(worst(await verifyDigestRun(worker.deps, options))).toBe("pass");
    expect(worker.posts).toHaveLength(2);
    expect(worker.posts[1]!).toBeGreaterThanOrEqual(Date.parse(retry));
  });

  test("PP10: a run that never completes is undetermined at the time limit, not a pass", async () => {
    const worker = fakeWorker({ lastRun: run({ completedAt: "2026-12-06T22:49:00.000Z" }), runFor: 10 * 60 * 60_000 });
    const findings = await verifyDigestRun(worker.deps, options);
    expect(findings).toEqual([{ check: "digest.run", verdict: "undetermined", detail: "no run of the deployed code completed within 150 min" }]);
    expect(worker.at() - Date.parse("2026-12-07T04:55:00Z")).toBeLessThanOrEqual(options.timeoutMs + options.pollMs);
  });
});

describe("Spec 031 Prod verification", () => {
  // Prod 2026-12-07: cost-guard was warn before any deploy.
  const before = [{ id: "publication", status: "ok" }, { id: "digest", status: "ok" }, { id: "cost-guard", status: "warn" }];
  test("PP11: a part that breaks after the deploy, or disappears, is a regression", () => {
    expect(worst(judgeComponents(before, [...before.slice(0, 2), { id: "cost-guard", status: "failed" }]))).toBe("regressed");
    expect(judgeComponents(before, before.slice(0, 2))[0]!.detail).toBe("cost-guard warn → absent");
    expect(worst(judgeComponents(before, null))).toBe("regressed");
  });

  test("PP11: a status that was already bad, or a change to warn or stale, is not blamed on the deploy", () => {
    expect(worst(judgeComponents([{ id: "digest", status: "failed" }], [{ id: "digest", status: "failed" }]))).toBe("pass");
    expect(worst(judgeComponents(before, [{ id: "publication", status: "stale" }, { id: "digest", status: "ok" }, { id: "cost-guard", status: "ok" }]))).toBe("pass");
    expect(worst(judgeComponents(null, null))).toBe("pass");
  });

  test("PP11: a page check that passed before and fails after is a regression; one that failed both times is undetermined", () => {
    expect(judgeBeforeAfter("pages.feed", true, false, "x").verdict).toBe("regressed");
    expect(judgeBeforeAfter("pages.feed", false, false, "x").verdict).toBe("undetermined");
    expect(judgeBeforeAfter("pages.feed", false, true, "x").verdict).toBe("pass");
  });
});

describe("Spec 031 rollback", () => {
  const before = { worker: "w-old", pages: "p-old" };
  test("PP12: both parts return to what was live before the deploy; a part still on it is left alone", () => {
    expect(rollbackTargets(before, { worker: "w-new", pages: "p-new" })).toEqual(["pages", "worker"]);
    expect(rollbackTargets(before, { worker: "w-old", pages: "p-new" })).toEqual(["pages"]);
    expect(rollbackTargets(before, { worker: "w-old", pages: "p-old" })).toEqual([]);
    // The Worker deploy failed half way and its version cannot be read: roll it back anyway.
    expect(rollbackTargets(before, { worker: null, pages: "p-old" })).toEqual(["worker"]);
  });
});

describe("Spec 031 summary and notice", () => {
  // Real: the PRs of v0.3.9..b465df9, classified by their own diffs.
  const prs = [
    { number: 191, title: "docs: record v0.3.9 and cost guard monitor on Prod", sha: "fd81621", reasons: [], jobs: [] },
    { number: 192, title: "Cost guard: judge the month's overage against a $5 budget", sha: "a419745", reasons: ["flag-default: apps/data-publisher-worker/src/cost-guard/guard.ts", "cost: apps/data-publisher-worker/src/cost-guard/evaluate.ts"], jobs: [] },
    { number: 193, title: "Spec 027: /health alarmAt | stale alarms", sha: "49b540d", reasons: [], jobs: [] },
    { number: 203, title: "Digest: replace the stopped translator model", sha: "b465df9", reasons: ["cost: packages/reference-pipeline/src/digest/estimate.ts"], jobs: ["digest"] },
  ];
  const high = { head: "b465df9a00", base: "v0.3.9", needsOwner: true, rangeReasons: ["flag-default: apps/data-publisher-worker/src/cost-guard/guard.ts", "cost: apps/data-publisher-worker/src/cost-guard/evaluate.ts"], prs, jobs: ["digest"], waitMinutes: 15 };
  test("PP21: a high-risk summary says so on its first line, with the rule, the file and the PR", () => {
    const text = promotionSummary(high);
    expect(text.split("\n")[0]).toBe("**High risk: waits for your approval on `production`.** flag-default in apps/data-publisher-worker/src/cost-guard/guard.ts (#192).");
    expect(text).toContain("| #192 | Cost guard: judge the month's overage against a $5 budget | flag-default, cost | — |");
    expect(text).toContain("| #193 | Spec 027: /health alarmAt \\| stale alarms | low | — |");
    expect(text).toContain("| #203 | Digest: replace the stopped translator model | cost | digest |");
    expect(text).toContain("one Prod digest run");
    expect(text).toContain("Reject in the deployment review");
  });

  test("PP21: a low-risk summary says how long it waits and how to cancel it; no digest run when the digest is not affected", () => {
    const text = promotionSummary({ ...high, needsOwner: false, rangeReasons: [], prs: [prs[2]!], jobs: [] });
    expect(text.split("\n")[0]).toBe("**Low risk: deploys after a 15-minute wait unless you cancel this run.**");
    expect(text).toContain("Cancel workflow on this run");
    expect(text).not.toContain("digest run");
  });

  test("PP21: each PR of the range gets one comment naming its risk and the run; never a second one", () => {
    const body = promotionComment({ row: prs[1]!, existing: ["LGTM"], runUrl: "https://github.com/o/r/actions/runs/1", needsOwner: true, waitMinutes: 15 });
    expect(body).toBe(`${PROMOTION_MARKER}\nThis PR is in a Prod promotion (high risk: flag-default, cost). It waits for the owner's approval on the \`production\` environment. Summary and controls: https://github.com/o/r/actions/runs/1`);
    expect(promotionComment({ row: prs[2]!, existing: [], runUrl: "u", needsOwner: false, waitMinutes: 15 })).toContain("(low risk). It deploys in about 15 minutes unless the run is cancelled.");
    expect(promotionComment({ row: prs[1]!, existing: [body!], runUrl: "u", needsOwner: true, waitMinutes: 15 })).toBeNull();
  });
});

describe("Spec 031 record and drift", () => {
  test("PP13: the record tag is the next patch version, and its message is the one evidence line", () => {
    expect(nextPatchTag(["v0.3.8", "v0.3.9", "v0.2.0"])).toBe("v0.3.10");
    expect(() => nextPatchTag([])).toThrow("no vX.Y.Z tag");
    const line = evidenceLine({
      tag: "v0.3.10", sha: "b465df9a0000000000000000000000000000000", base: "v0.3.9",
      findings: [{ check: "health", verdict: "pass", detail: "" }, { check: "digest.translation", verdict: "pass", detail: "" }],
      components: [{ id: "publication", status: "ok" }, { id: "cost-guard", status: "ok" }],
    });
    expect(line).toBe("v0.3.10: promoted b465df9 (after v0.3.9) to Prod automatically. /health components: publication ok, cost-guard ok. Checks passed: health, digest.translation.");
  });

  // Real: v0.3.8 → v0.3.9 held one code commit (a0023cd); v0.3.9..b465df9 holds #192, #193, #194, #203.
  const v039 = Date.parse("2026-11-05T00:50:15Z");
  const pending = [1793884663, 1793932302, 1794487219, 1796618904].map((seconds) => seconds * 1000);
  test("PP14: lead time per tag is tag time minus commit time, as median and max days", () => {
    expect(leadTimeRows([{ tag: "v0.3.9", taggedAt: v039, commitTimes: [1793764563_000] }])).toEqual([
      { tag: "v0.3.9", tagged: "2026-11-05 00:50", commits: 1, medianDays: 0.87, maxDays: 0.87 },
    ]);
    expect(leadTimeRows([{ tag: "v0.0.1", taggedAt: v039, commitTimes: [] }])[0]).toMatchObject({ commits: 0, medianDays: null, maxDays: null });
  });

  test("PP14: main is over the limit when its oldest code commit not on Prod waited longer than N days", () => {
    const now = Date.parse("2026-12-07T06:56:00Z");
    expect(drift(pending, now, 3)).toEqual({ commits: 4, oldestDays: 31.73, over: true });
    // Positive control: after a promotion only #203 (merged that morning) would wait.
    expect(drift(pending.slice(3), now, 3)).toMatchObject({ commits: 1, over: false });
    expect(drift([], now, 3)).toEqual({ commits: 0, oldestDays: null, over: false });
  });
});

interface Step { readonly name?: string; readonly id?: string; readonly run?: string; readonly if?: string; readonly uses?: string; readonly env?: Record<string, string>; readonly with?: Record<string, unknown> }
interface Job { readonly if?: string; readonly needs?: string | string[]; readonly environment?: { readonly name: string } | string; readonly steps: readonly Step[]; readonly concurrency?: { group: string; "cancel-in-progress": boolean }; readonly permissions?: Record<string, string>; readonly "timeout-minutes"?: number }
interface Workflow { readonly on: Record<string, unknown>; readonly jobs: Record<string, Job>; readonly concurrency?: { group: string; "cancel-in-progress": boolean | string } }
const workflow = async (name: string) => Bun.YAML.parse(await read(`.github/workflows/${name}`)) as Workflow;

describe("Spec 031 workflows", () => {
  test("PP15: nothing deploys to Prod automatically unless the repository variable PROD_AUTO_DEPLOY is true", async () => {
    const promote = await workflow("promote-production.yml");
    const deploying = Object.entries(promote.jobs).filter(([, job]) => job.steps.some((step) => /deploy-pages\.ts production|deploy:production/u.test(step.run ?? "")));
    expect(deploying.map(([id]) => id)).toEqual(["promote"]);
    expect(deploying[0]![1].if).toContain("vars.PROD_AUTO_DEPLOY == 'true'");
    expect(deploying[0]![1].if).toContain("needs.classify.outputs.deploy == 'true'");
    // The classification reports either way; it only runs on a green push to main from this repository.
    const classifyIf = promote.jobs.classify!.if!;
    for (const part of ["workflow_run.conclusion == 'success'", "workflow_run.event == 'push'", "workflow_run.head_branch == 'main'", "workflow_run.head_repository.full_name == github.repository"]) expect(classifyIf).toContain(part);
  });

  test("PP15: an owner-boundary deploy runs in the production environment (required reviewer); others in production-auto", async () => {
    const job = (await workflow("promote-production.yml")).jobs.promote!;
    expect(typeof job.environment === "object" && job.environment.name).toBe("${{ needs.classify.outputs.needs_owner == 'true' && 'production' || 'production-auto' }}");
  });

  test("PP15: rollback runs only after a started deploy that failed or regressed; the tag only after a pass", async () => {
    const steps = (await workflow("promote-production.yml")).jobs.promote!.steps;
    const step = (id: string) => steps.find((entry) => entry.id === id)!;
    const index = (id: string) => steps.findIndex((entry) => entry.id === id);
    expect(index("snapshot")).toBeLessThan(index("deploy_pages"));
    expect(index("deploy_pages")).toBeLessThan(index("deploy_worker"));
    expect(index("deploy_worker")).toBeLessThan(index("verify"));
    expect(step("rollback").if).toBe("${{ failure() && steps.snapshot.outputs.proceed == 'true' && (steps.deploy_pages.outcome == 'failure' || steps.deploy_worker.outcome == 'failure' || steps.verify.outputs.verdict == 'regressed') }}");
    expect(step("tag").if).toBe("${{ success() && steps.snapshot.outputs.proceed == 'true' && steps.verify.outputs.verdict == 'pass' }}");
    for (const id of ["deploy_pages", "deploy_worker", "verify"]) expect(step(id).if).toBe("${{ steps.snapshot.outputs.proceed == 'true' }}");
    // The same runtime-secret check as the tag deploy, before anything deploys.
    const check = steps.findIndex((entry) => entry.name === "Require provisioned production runtime secrets");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(index("snapshot"));
    for (const name of ["GITHUB_SOURCE_TOKEN", "MANUAL_TRIGGER_TOKEN", "CF_ANALYTICS_TOKEN"]) expect(steps[check]!.run).toContain(name);
  });

  test("PP15: a promotion is never cancelled half way, and shares the Prod deploy lock with a tag deploy", async () => {
    const promote = await workflow("promote-production.yml");
    expect(promote.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(promote.jobs.promote!.concurrency).toEqual({ group: "pages-production", "cancel-in-progress": false });
    const ci = await workflow("ci.yml");
    expect(ci.jobs["deploy-production"]!.concurrency).toEqual({ group: "pages-production", "cancel-in-progress": false });
  });

  test("PP15: no workflow hands the all-routes MANUAL_TRIGGER_TOKEN to a job; the verify tokens are environment secrets", async () => {
    for (const name of ["ci.yml", "promote-production.yml", "ingest.yml", "backfill.yml", "feature-map-site.yml"]) expect(await read(`.github/workflows/${name}`)).not.toContain("secrets.MANUAL_TRIGGER_TOKEN");
    const ci = await workflow("ci.yml");
    const verify = ci.jobs["verify-development"]!;
    expect(verify.needs).toEqual(["deploy-development", "e2e-development"]);
    expect(typeof verify.environment === "object" ? verify.environment.name : verify.environment).toBe("development");
    expect(JSON.stringify(verify.steps)).toContain("secrets.DEV_VERIFY_TRIGGER_TOKEN");
    expect(JSON.stringify((await workflow("promote-production.yml")).jobs.promote!.steps)).toContain("secrets.PROD_VERIFY_TRIGGER_TOKEN");
  });

  test("PP15: the drift check runs daily on its own, so a stopped promotion is visible without a push", async () => {
    const promote = await workflow("promote-production.yml");
    expect(promote.on).toHaveProperty("schedule");
    const steps = JSON.stringify(promote.jobs.drift!.steps);
    expect(steps).toContain("scripts/release/lead-time.ts --check");
    expect(steps).toContain("vars.PROD_DRIFT_MAX_DAYS || 3");
  });

  test("PP21: only the classify job may comment on PRs, and it can read both environments", async () => {
    const promote = await workflow("promote-production.yml");
    expect(promote.jobs.classify!.permissions).toEqual({ contents: "read", "pull-requests": "write", issues: "write" });
    expect(promote.jobs.promote!.permissions).toEqual({ contents: "write", actions: "read" });
  });
});
