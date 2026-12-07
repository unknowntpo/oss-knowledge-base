// Spec 031: the pure rules of the automatic Prod promotion. No I/O here, so every rule is unit-tested
// (scripts/test/prod-promotion.test.ts); scripts/release/promote.ts is the thin adapter around them.

export type Verdict = "pass" | "regressed" | "undetermined";
export interface Finding { readonly check: string; readonly verdict: Verdict; readonly detail: string }

/** A changed path from `git diff --name-status --no-renames`. */
export interface Change { readonly status: string; readonly path: string }

/** Behavior 1: a range with none of these has nothing to deploy. The same list defines a "code commit" for lead time. */
export const CODE_PATHS = ["apps/", "packages/", ".github/", "scripts/"] as const;

export const OWNER_LABEL = "needs-owner";

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

const under = (...prefixes: readonly string[]) => (change: Change) => prefixes.some((prefix) => change.path === prefix || (prefix.endsWith("/") && change.path.startsWith(prefix)));

/**
 * Behavior 2: the machine rules for "this deploy changes Prod behavior at the boundary the owner keeps" (docs/process/
 * workflow.md, "Promote to Prod automatically"). `asks` names the owner-boundary item each rule stands for. They over-ask
 * on purpose: a path that can change Prod behavior asks, even when this diff does not.
 */
export const OWNER_RULES: readonly { readonly id: string; readonly asks: string; readonly matches: (change: Change) => boolean }[] = [
  { id: "prod-config", asks: "turning on a flag on Prod, changing Prod configuration, a Durable Object migration", matches: (change) => /^apps\/[^/]+\/wrangler\.production\.jsonc$/u.test(change.path) },
  {
    id: "flag-default", asks: "turning on a flag on Prod (what an unset or invalid flag means)",
    matches: under("apps/data-publisher-worker/src/cost-guard/guard.ts", "apps/data-publisher-worker/src/retention/plan.ts", "apps/data-publisher-worker/src/signals/profile.ts", "packages/sre-agent/src/firings.ts"),
  },
  { id: "cost", asks: "a cost increase (caps and the cost guard)", matches: under("packages/reference-pipeline/src/digest/estimate.ts", "packages/sre-agent/src/state.ts", "apps/data-publisher-worker/src/cost-guard/") },
  { id: "deletes-data", asks: "deleting data", matches: under("apps/data-publisher-worker/src/retention/") },
  { id: "new-public-surface", asks: "a new public surface (a new Pages Function route)", matches: (change) => change.status === "A" && change.path.startsWith("apps/web/functions/") && !change.path.startsWith("apps/web/functions/_shared/") },
  {
    id: "promotion-machinery", asks: "credentials, permissions and the deploy itself (a change here could remove a rule above)",
    matches: under(".github/", "scripts/release/", "docs/process/deploy-windows.json", "apps/web/scripts/deploy-pages.ts"),
  },
];

export interface Classification { readonly deploy: boolean; readonly needsOwner: boolean; readonly reasons: readonly string[] }

/** Behaviors 1, 2. `labels` are the labels of every PR in the range; `null` means they could not be read, which asks the owner. */
export function classify(changes: readonly Change[], labels: readonly string[] | null): Classification {
  const deploy = changes.some((change) => CODE_PATHS.some((prefix) => change.path.startsWith(prefix)));
  const reasons: string[] = [];
  for (const rule of OWNER_RULES) {
    const hits = changes.filter(rule.matches).map((change) => change.path);
    if (hits.length > 0) reasons.push(`${rule.id}: ${hits.slice(0, 3).join(", ")}${hits.length > 3 ? ` (+${hits.length - 3})` : ""}`);
  }
  if (labels === null) reasons.push("labels-unknown: the PR labels of the range could not be read");
  else if (labels.includes(OWNER_LABEL)) reasons.push(`label: a PR in the range carries ${OWNER_LABEL}`);
  return { deploy, needsOwner: deploy && reasons.length > 0, reasons };
}

/** Behavior 4: the jobs with an on-demand verification, and the paths that affect each. One row adds a job. */
export const JOB_PATHS: Readonly<Record<string, readonly string[]>> = {
  digest: ["apps/data-publisher-worker/src/digest/", "packages/reference-pipeline/src/digest/"],
};

export function affectedJobs(changes: readonly Change[]): string[] {
  return Object.entries(JOB_PATHS).filter(([, paths]) => changes.some(under(...paths))).map(([job]) => job);
}

export function parseNameStatus(output: string): Change[] {
  return output.split("\n").filter((line) => line.trim() !== "").map((line) => {
    const [status, ...path] = line.split("\t");
    return { status: status!.slice(0, 1), path: path.join("\t") };
  });
}

// --- Tags and ordering -------------------------------------------------------------------------

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/u;

/** The newest plain `vX.Y.Z` tag by version, or null. */
export function newestTag(tags: readonly string[]): string | null {
  const parsed = tags.flatMap((tag) => { const match = SEMVER.exec(tag); return match ? [{ tag, parts: match.slice(1).map(Number) }] : []; });
  parsed.sort((a, b) => a.parts[0]! - b.parts[0]! || a.parts[1]! - b.parts[1]! || a.parts[2]! - b.parts[2]!);
  return parsed.at(-1)?.tag ?? null;
}

/** Behavior 9: the record tag of an automatic promotion is the next patch version. */
export function nextPatchTag(tags: readonly string[]): string {
  const newest = newestTag(tags);
  if (newest === null) throw new Error("no vX.Y.Z tag to count from");
  const [, major, minor, patch] = SEMVER.exec(newest)!;
  return `v${major}.${minor}.${Number(patch) + 1}`;
}

/**
 * Behavior 5: a promotion only moves Prod forward. `tagIsAncestorOfHead`: the newest tag's commit is an ancestor of
 * the candidate. A candidate at or behind the tag was superseded (an approval given late must not deploy older code).
 */
export function ordering(input: { readonly headIsOnMain: boolean; readonly tagIsAncestorOfHead: boolean; readonly headEqualsTag: boolean }): { readonly proceed: boolean; readonly reason: string } {
  if (!input.headIsOnMain) return { proceed: false, reason: "the candidate is not reachable from origin/main" };
  if (input.headEqualsTag) return { proceed: false, reason: "superseded: the newest tag is already this commit" };
  if (!input.tagIsAncestorOfHead) return { proceed: false, reason: "superseded: the newest tag is not an ancestor of this commit (Prod is already ahead of it)" };
  return { proceed: true, reason: "the candidate is ahead of the newest tag" };
}

/**
 * Behaviors 2 and 12 (PP4): with the switch on, a promotion starts only when its environment really makes it wait. An
 * owner-boundary promotion needs `production` to require a reviewer; any other needs `production-auto` to have a wait
 * timer of at least one minute (the owner's look before the deploy). Each environment is the body of
 * `GET /repos/{repo}/environments/{name}`, or null when it could not be read. Fails closed.
 */
export function environmentGuard(needsOwner: boolean, environments: { readonly production: unknown; readonly productionAuto: unknown }): { readonly ok: boolean; readonly reason: string } {
  const name = needsOwner ? "production" : "production-auto";
  const rules = record(needsOwner ? environments.production : environments.productionAuto).protection_rules;
  if (!Array.isArray(rules)) return { ok: false, reason: `the ${name} environment could not be read; the deploy would not wait` };
  const rule = (type: string) => rules.map(record).find((entry) => entry.type === type);
  if (needsOwner) {
    const reviewers = rule("required_reviewers")?.reviewers;
    return Array.isArray(reviewers) && reviewers.length > 0
      ? { ok: true, reason: `the production environment requires ${reviewers.length} reviewer(s)` }
      : { ok: false, reason: "the production environment has no required reviewer; an owner-boundary deploy would not wait for approval" };
  }
  const minutes = rule("wait_timer")?.wait_timer;
  return typeof minutes === "number" && minutes >= 1
    ? { ok: true, reason: `the production-auto environment waits ${minutes} min` }
    : { ok: false, reason: "the production-auto environment has no wait timer; the owner would get no time to look before the deploy" };
}

// --- The summary the owner reads (Behavior 12) ---------------------------------------------------

/** One PR (or commit without a PR) of the range, with its own classification. */
export interface PrRow { readonly number: number | null; readonly title: string; readonly sha: string; readonly reasons: readonly string[]; readonly jobs: readonly string[] }

export const PROMOTION_MARKER = "<!-- spec-031-promotion -->";

const prName = (row: PrRow) => (row.number === null ? `\`${row.sha.slice(0, 7)}\`` : `#${row.number}`);

/**
 * PP21: the run summary. Its first line says whether the owner must approve and, if so, the first rule, PR and file
 * that made it high risk; then the PRs with their risk, the checks that will run, and how it is undone.
 */
export function promotionSummary(input: {
  readonly head: string; readonly base: string; readonly needsOwner: boolean; readonly rangeReasons: readonly string[]; readonly prs: readonly PrRow[];
  readonly jobs: readonly string[]; readonly waitMinutes: number | null;
}): string {
  const first = input.prs.find((row) => row.reasons.length > 0);
  const why = first !== undefined ? `${first.reasons[0]!.replace(/: /u, " in ")} (${prName(first)})` : input.rangeReasons[0] ?? "a rule of the whole range";
  const headline = input.needsOwner
    ? `**High risk: waits for your approval on \`production\`.** ${why}.`
    : `**Low risk: deploys ${input.waitMinutes === null ? "after the production-auto wait" : `after a ${input.waitMinutes}-minute wait`} unless you cancel this run.**`;
  const rows = input.prs.map((row) => `| ${prName(row)} | ${row.title.replaceAll("|", "\\|")} | ${row.reasons.length === 0 ? "low" : row.reasons.map((reason) => reason.split(":")[0]).join(", ")} | ${row.jobs.length === 0 ? "—" : row.jobs.join(", ")} |`);
  return [
    headline,
    `Prod promotion of \`${input.head.slice(0, 7)}\` after \`${input.base}\`.`,
    ["| PR | Title | Risk | On-demand run |", "| --- | --- | --- | --- |", ...rows].join("\n"),
    input.needsOwner ? `Why it needs you:\n${input.rangeReasons.map((reason) => `- ${reason}`).join("\n")}` : "",
    `Checks after the deploy: \`/health\` components against a snapshot, \`/\` and \`/api/feed\`${input.jobs.includes("digest") ? ", one Prod digest run (translated, zh-Hant has Han characters)" : ""}.`,
    "Undo: a failed deploy or a regressed check returns Pages and the Worker to the versions live now (a flag set in `wrangler.production.jsonc` returns with the Worker version). Data is not rolled back.",
    input.needsOwner ? "To stop it: Reject in the deployment review, or let the approval expire." : "To stop it: Cancel workflow on this run before the wait ends. To stop later promotions too: label the PR `needs-owner`, or set `PROD_AUTO_DEPLOY` to `false`.",
  ].filter((part) => part !== "").join("\n\n");
}

/** PP21: the comment on each PR of the range (GitHub notifies its participants). Null when the PR already has one. */
export function promotionComment(input: { readonly row: PrRow; readonly existing: readonly string[]; readonly runUrl: string; readonly needsOwner: boolean; readonly waitMinutes: number | null }): string | null {
  if (input.existing.some((body) => body.includes(PROMOTION_MARKER))) return null;
  const risk = input.row.reasons.length === 0 ? "low risk" : `high risk: ${input.row.reasons.map((reason) => reason.split(":")[0]).join(", ")}`;
  const next = input.needsOwner
    ? "It waits for the owner's approval on the `production` environment."
    : `It deploys ${input.waitMinutes === null ? "after the production-auto wait" : `in about ${input.waitMinutes} minutes`} unless the run is cancelled.`;
  return `${PROMOTION_MARKER}\nThis PR is in a Prod promotion (${risk}). ${next} Summary and controls: ${input.runUrl}`;
}

// --- Windows -----------------------------------------------------------------------------------

/** A daily UTC window `from`–`to` (`HH:MM`); `to` earlier than `from` wraps past midnight. */
export interface Window { readonly name: string; readonly from: string; readonly to: string; readonly reason: string }

const minuteOfDay = (text: string): number => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(text);
  if (!match) throw new Error(`not an HH:MM time: ${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
};

const inside = (minute: number, window: Window): boolean => {
  const from = minuteOfDay(window.from);
  const to = minuteOfDay(window.to);
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
};

/** Behavior 6: when `now` is inside a window, the instant that window ends; otherwise null. */
export function windowEnd(now: Date, windows: readonly Window[]): Date | null {
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  const hit = windows.find((window) => inside(minute, window));
  if (hit === undefined) return null;
  const to = minuteOfDay(hit.to);
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Math.floor(to / 60), to % 60));
  if (end.getTime() <= now.getTime()) end.setUTCDate(end.getUTCDate() + 1);
  return end;
}

/** The minute of the day of a daily cron `m h * * *`; any other shape throws, so a new kind of cron fails the windows test. */
export function cronMinuteOfDay(cron: string): number {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* \*$/u.exec(cron.trim());
  if (!match) throw new Error(`not a daily cron: ${cron}`);
  return Number(match[2]) * 60 + Number(match[1]);
}

/** PP8: the crons whose `[cron − before, cron + after]` minutes are not all inside one of the windows. */
export function uncoveredCrons(crons: readonly string[], windows: readonly Window[], beforeMin: number, afterMin: number): string[] {
  return crons.filter((cron) => {
    const at = cronMinuteOfDay(cron);
    for (let offset = -beforeMin; offset <= afterMin; offset += 1) {
      if (!windows.some((window) => inside(((at + offset) % 1440 + 1440) % 1440, window))) return true;
    }
    return false;
  });
}

// --- Verification ------------------------------------------------------------------------------

export const worst = (findings: readonly Finding[]): Verdict =>
  findings.some((finding) => finding.verdict === "regressed") ? "regressed" : findings.some((finding) => finding.verdict === "undetermined") ? "undetermined" : "pass";

/** Spec 028 OB36: the share of zh-Hant items a run may leave untranslated. */
export const NOT_TRANSLATED_MAX = 0.2;

const han = (text: string): number => text.match(/\p{Script=Han}/gu)?.length ?? 0;

/**
 * Behavior 7 (digest): one real run judged from `/health.digest.lastRun` and the zh-Hant digest the page reads.
 * `modelErrors` is not judged: a run that retried and translated is healthy (Dev 2026-12-06 reports `ok: true` with 8).
 */
export function judgeDigest(lastRun: unknown, zhDigest: { readonly status: number; readonly text: string } | null): Finding[] {
  const run = record(lastRun);
  const findings: Finding[] = [];
  if (run.ok !== true || run.dryRun === true) {
    return [{ check: "digest.lastRun", verdict: "regressed", detail: `ok ${String(run.ok)}, dryRun ${String(run.dryRun)}${typeof run.error === "string" ? `, error ${run.error}` : ""}` }];
  }
  findings.push({ check: "digest.lastRun", verdict: "pass", detail: `ok at ${String(run.completedAt)}` });
  // A run cut short by the daily neuron cap proves nothing about the code.
  if (run.limited === true) findings.push({ check: "digest.limited", verdict: "undetermined", detail: "the run hit the daily neuron cap" });
  if (typeof run.notTranslated === "number" && typeof run.translatable === "number") {
    const share = run.translatable === 0 ? 0 : run.notTranslated / run.translatable;
    findings.push({ check: "digest.translation", verdict: share <= NOT_TRANSLATED_MAX ? "pass" : "regressed", detail: `${run.notTranslated} of ${run.translatable} items not translated (limit ${NOT_TRANSLATED_MAX * 100} %)` });
  }
  if (zhDigest === null || zhDigest.status !== 200) {
    findings.push({ check: "digest.zh-Hant", verdict: "regressed", detail: `GET /api/digest?locale=zh-Hant answered ${zhDigest?.status ?? "nothing"}` });
  } else {
    const count = han(zhDigest.text);
    findings.push({ check: "digest.zh-Hant", verdict: count > 0 ? "pass" : "regressed", detail: `${count} Han characters in ${zhDigest.text.length} characters` });
  }
  return findings;
}

/** When the run recorded in `lastRun` started, or null when the record cannot tell. */
export function runStartedAt(lastRun: unknown): number | null {
  const run = record(lastRun);
  const completed = Date.parse(typeof run.completedAt === "string" ? run.completedAt : "");
  return Number.isNaN(completed) || typeof run.durationMs !== "number" ? null : completed - run.durationMs;
}

export interface Component { readonly id: string; readonly status: string }

export function componentsOf(health: unknown): Component[] | null {
  const list = record(health).components;
  if (!Array.isArray(list)) return null;
  return list.flatMap((entry) => { const item = record(entry); return typeof item.id === "string" && typeof item.status === "string" ? [{ id: item.id, status: item.status }] : []; });
}

const BROKEN = new Set(["failed", "unknown"]);

/**
 * Behavior 7 (components): compared with the snapshot taken before the deploy, so a status that was already bad is not
 * blamed on the deploy (Prod 2026-12-07: `cost-guard` is `warn` before any deploy). `warn` and `stale` never fail it.
 */
export function judgeComponents(before: readonly Component[] | null, after: readonly Component[] | null): Finding[] {
  if (after === null) {
    return [before === null
      ? { check: "health.components", verdict: "pass", detail: "no components field before or after the deploy; not compared" }
      : { check: "health.components", verdict: "regressed", detail: "the components field is gone after the deploy" }];
  }
  if (before === null) return [{ check: "health.components", verdict: "pass", detail: `no components before the deploy; after: ${after.map((entry) => `${entry.id} ${entry.status}`).join(", ")}` }];
  const earlier = new Map(before.map((entry) => [entry.id, entry.status]));
  const later = new Map(after.map((entry) => [entry.id, entry.status]));
  const broken = after.filter((entry) => BROKEN.has(entry.status) && !BROKEN.has(earlier.get(entry.id) ?? "ok")).map((entry) => `${entry.id} ${earlier.get(entry.id) ?? "absent"} → ${entry.status}`);
  const gone = before.filter((entry) => !later.has(entry.id)).map((entry) => `${entry.id} ${entry.status} → absent`);
  const changed = after.filter((entry) => earlier.has(entry.id) && earlier.get(entry.id) !== entry.status).map((entry) => `${entry.id} ${earlier.get(entry.id)} → ${entry.status}`);
  if (broken.length + gone.length > 0) return [{ check: "health.components", verdict: "regressed", detail: [...broken, ...gone].join("; ") }];
  return [{ check: "health.components", verdict: "pass", detail: changed.length > 0 ? `changed, none broken: ${changed.join("; ")}` : `${after.length} components, none changed` }];
}

/** Behavior 7 (pages): a check that passed before the deploy and fails after it is a regression; one that failed both times is not judged. */
export function judgeBeforeAfter(check: string, before: boolean, after: boolean, detail: string): Finding {
  if (after) return { check, verdict: "pass", detail };
  return { check, verdict: before ? "regressed" : "undetermined", detail: before ? detail : `${detail} (it failed before the deploy too)` };
}

// --- The on-demand run -------------------------------------------------------------------------

export interface JobVerifyDeps {
  /** GET /health; throws when it cannot be read. */
  readonly health: () => Promise<unknown>;
  /** POST /digest/run with the verify token. */
  readonly trigger: () => Promise<{ readonly status: number; readonly body: unknown }>;
  readonly zhDigest: () => Promise<{ readonly status: number; readonly text: string } | null>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** The end of the on-demand quiet window at `at`, or null outside it. */
  readonly quietUntil: (at: Date) => Date | null;
  readonly log?: (line: string) => void;
}

export interface JobVerifyOptions {
  /** A run that started at or after this instant ran the code under test. */
  readonly since: number;
  readonly timeoutMs: number;
  readonly pollMs: number;
}

/**
 * Behavior 4: wait for one real digest run of the deployed code and judge it. A run that already started after
 * `since` (the daily cron, an earlier verification) is used as is; otherwise one run is requested, outside the quiet
 * window. Every refusal ends in a stated verdict; nothing waits past `timeoutMs`.
 */
export async function verifyDigestRun(deps: JobVerifyDeps, options: JobVerifyOptions): Promise<Finding[]> {
  const log = deps.log ?? (() => {});
  const deadline = deps.now() + options.timeoutMs;
  let triggeredAt: number | null = null;
  let notBefore = 0;
  let lastError = "";
  while (deps.now() < deadline) {
    let health: unknown;
    try {
      health = await deps.health();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await deps.sleep(options.pollMs);
      continue;
    }
    const digest = record(record(health).digest);
    if (digest.enabled === false) return [{ check: "digest.run", verdict: "pass", detail: "the digest is off in this environment; nothing to run" }];
    const run = digest.lastRun;
    const completed = Date.parse(String(record(run).completedAt ?? ""));
    const started = runStartedAt(run);
    const ours = triggeredAt !== null && !Number.isNaN(completed) && completed > triggeredAt;
    if (ours || (started !== null && started >= options.since)) {
      return [{ check: "digest.run", verdict: "pass", detail: ours ? "the requested run completed" : "a run that started after the deploy was found" }, ...judgeDigest(run, await deps.zhDigest())];
    }
    const now = deps.now();
    if (triggeredAt === null && now >= notBefore && digest.running !== true && digest.scheduled !== true) {
      const quiet = deps.quietUntil(new Date(now));
      if (quiet !== null) {
        log(`inside the on-demand quiet window until ${quiet.toISOString()}; waiting for the scheduled run or the window's end`);
        notBefore = quiet.getTime();
      } else {
        const answer = await deps.trigger();
        const skipped = record(answer.body).skipped;
        log(`POST /digest/run answered ${answer.status}${typeof skipped === "string" ? ` (${skipped})` : ""}`);
        if (answer.status === 202) triggeredAt = now;
        else if (answer.status === 403) return [{ check: "digest.run", verdict: "pass", detail: "the digest is off in this environment; nothing to run" }];
        else if (answer.status === 409 && skipped === "already-running") notBefore = now + options.pollMs;
        else if (answer.status === 409 && skipped === "verify-too-soon") {
          const retry = Date.parse(String(record(answer.body).retryAfter ?? ""));
          if (Number.isNaN(retry) || retry >= deadline) return [{ check: "digest.run", verdict: "undetermined", detail: "refused as too soon after the last run, and the wait would pass the time limit" }];
          notBefore = retry;
        } else if (answer.status === 409 && skipped === "verify-daily-limit") return [{ check: "digest.run", verdict: "undetermined", detail: "the verify token's daily run limit is used up; the next scheduled run or tomorrow's promotion verifies it" }];
        else if (answer.status === 503) return [{ check: "digest.run", verdict: "undetermined", detail: "the cost guard refused the run" }];
        else if (answer.status === 401) return [{ check: "digest.run", verdict: "undetermined", detail: "the Worker did not accept the verify token (secret missing or different on the Worker)" }];
        else return [{ check: "digest.run", verdict: "undetermined", detail: `POST /digest/run answered ${answer.status}` }];
      }
    }
    await deps.sleep(options.pollMs);
  }
  return [{ check: "digest.run", verdict: "undetermined", detail: `no run of the deployed code completed within ${Math.round(options.timeoutMs / 60_000)} min${lastError === "" ? "" : ` (last /health error: ${lastError})`}` }];
}

// --- Rollback (Behavior 8) ----------------------------------------------------------------------

/** What was live before the deploy, per part. */
export interface LiveVersions { readonly worker: string | null; readonly pages: string | null }

/**
 * PP12: the parts to return to their version from before the deploy. A part already on it is left alone; a part whose
 * live version cannot be read is rolled back anyway (returning to the snapshot is idempotent).
 */
export function rollbackTargets(before: { readonly worker: string; readonly pages: string }, live: LiveVersions): ("worker" | "pages")[] {
  return (["pages", "worker"] as const).filter((part) => live[part] !== before[part]);
}

// --- Lead time (Behavior 10) ---------------------------------------------------------------------

export interface TagTimes { readonly tag: string; readonly taggedAt: number; readonly commitTimes: readonly number[] }
export interface LeadTimeRow { readonly tag: string; readonly tagged: string; readonly commits: number; readonly medianDays: number | null; readonly maxDays: number | null }

const DAY_MS = 86_400_000;
const round = (value: number) => Math.round(value * 100) / 100;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function leadTimeRows(tags: readonly TagTimes[]): LeadTimeRow[] {
  return tags.map(({ tag, taggedAt, commitTimes }) => {
    const days = commitTimes.map((time) => (taggedAt - time) / DAY_MS);
    const middle = median(days);
    return { tag, tagged: new Date(taggedAt).toISOString().slice(0, 16).replace("T", " "), commits: days.length, medianDays: middle === null ? null : round(middle), maxDays: days.length === 0 ? null : round(Math.max(...days)) };
  });
}

export interface Drift { readonly commits: number; readonly oldestDays: number | null; readonly over: boolean }

/** PP14: `main` is over the limit when its oldest code commit not on Prod has waited more than `maxDays`. */
export function drift(commitTimes: readonly number[], now: number, maxDays: number): Drift {
  if (commitTimes.length === 0) return { commits: 0, oldestDays: null, over: false };
  const oldestDays = (now - Math.min(...commitTimes)) / DAY_MS;
  return { commits: commitTimes.length, oldestDays: round(oldestDays), over: oldestDays > maxDays };
}

export function formatRows(rows: readonly LeadTimeRow[]): string {
  const cell = (value: number | null) => (value === null ? "—" : `${value} d`);
  return ["| Prod tag | Tagged (UTC) | Code commits | Median | Max |", "| --- | --- | --- | --- | --- |", ...rows.map((row) => `| \`${row.tag}\` | ${row.tagged} | ${row.commits} | ${cell(row.medianDays)} | ${cell(row.maxDays)} |`)].join("\n");
}

// --- Evidence ----------------------------------------------------------------------------------

/** Behavior 9: the one line the owner gets after a promotion (workflow.md, "Promote to Prod automatically": commit, observed values, checks). */
export function evidenceLine(input: { readonly tag: string; readonly sha: string; readonly base: string; readonly findings: readonly Finding[]; readonly components: readonly Component[] | null }): string {
  const checks = input.findings.filter((finding) => finding.verdict === "pass").map((finding) => finding.check).join(", ");
  const components = input.components === null ? "no components field" : input.components.map((entry) => `${entry.id} ${entry.status}`).join(", ");
  return `${input.tag}: promoted ${input.sha.slice(0, 7)} (after ${input.base}) to Prod automatically. /health components: ${components}. Checks passed: ${checks}.`;
}

export function findingsTable(findings: readonly Finding[]): string {
  return ["| Check | Verdict | Detail |", "| --- | --- | --- |", ...findings.map((finding) => `| ${finding.check} | ${finding.verdict} | ${finding.detail.replaceAll("|", "\\|")} |`)].join("\n");
}
