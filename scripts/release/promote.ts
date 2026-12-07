// Spec 031: the adapter between the workflows and scripts/release/promotion.ts (the rules live there).
//
//   bun scripts/release/promote.ts classify    --head <sha>
//   bun scripts/release/promote.ts verify-dev  --head <sha> --before <sha> --deployed-at <ISO time>
//   bun scripts/release/promote.ts wait-window
//   bun scripts/release/promote.ts snapshot    --head <sha> --out <file>
//   bun scripts/release/promote.ts verify      --snapshot <file> --head <sha> --base <tag> --since <ISO time> --findings <file>
//   bun scripts/release/promote.ts rollback    --snapshot <file> --head <sha>
//   bun scripts/release/promote.ts tag         --head <sha> --base <tag> --findings <file>
//
// Tokens come from the environment only (VERIFY_TRIGGER_TOKEN, CLOUDFLARE_API_TOKEN, GITHUB_TOKEN) and are never
// printed. The only POSTs are `POST /digest/run` with the verify token and the Cloudflare Pages rollback.
import { execFile } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getWithAccess, readAccessHeaders } from "../verify/access";
import { targets } from "../verify/args";
import {
  affectedJobs, classify, componentsOf, evidenceLine, findingsTable, JOB_PATHS, judgeBeforeAfter, judgeComponents, newestTag, nextPatchTag, ordering,
  environmentGuard, parseNameStatus, promotionComment, promotionSummary, rollbackTargets, type PrRow, verifyDigestRun, windowEnd, worst, type Change, type Component, type Finding, type Window,
} from "./promotion";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workerDir = join(root, "apps/data-publisher-worker");
const PAGES_PROJECT = "oss-knowledge-base";
const VERIFY_TIMEOUT_MS = 150 * 60_000;
const POLL_MS = 20_000;

type Target = "dev" | "prod";

function flag(name: string, required = true): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined && required) throw new Error(`--${name} is required`);
  return value ?? "";
}

const exec = promisify(execFile);
async function run(command: readonly string[], cwd = root): Promise<string> {
  try {
    return (await exec(command[0]!, command.slice(1), { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: string };
    throw new Error(`${command.slice(0, 4).join(" ")} failed (${String(failure.code)}): ${(failure.stderr ?? "").trim().slice(0, 500)}`);
  }
}
const git = (...args: string[]) => run(["git", ...args]);
const succeeds = (...args: string[]) => exec("git", args, { cwd: root }).then(() => true, () => false);

async function output(values: Readonly<Record<string, string>>): Promise<void> {
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n");
  console.log(lines);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${lines}\n`);
}
async function summary(markdown: string): Promise<void> {
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n\n`);
}

const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const windows = async (): Promise<{ production: { deploy: Window[] }; development: { digestOnDemand: Window[] } }> =>
  readJson(join(root, "docs/process/deploy-windows.json"));

async function tags(): Promise<string[]> {
  return (await git("tag", "--list", "v*")).split("\n").filter((line) => line !== "");
}
async function baseTag(): Promise<string> {
  const explicit = flag("base", false);
  const base = explicit !== "" ? explicit : newestTag(await tags());
  if (base === null) throw new Error("no vX.Y.Z tag found; the checkout needs the tags (fetch-depth: 0)");
  return base;
}
const changesIn = async (range: string): Promise<Change[]> => parseNameStatus(await git("diff", "--name-status", "--no-renames", range));

const github = async (path: string, init: RequestInit = {}): Promise<Response | null> => {
  const token = process.env.GITHUB_TOKEN ?? "";
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (token === "" || repository === "") return null;
  return fetch(`https://api.github.com/repos/${repository}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...init.headers } });
};

interface RangePr { readonly row: PrRow; readonly labels: readonly string[] }

/**
 * Each first-parent commit of the range (a squash-merged PR) with its PR, labels and own classification. `labels` of
 * the whole range is null when any PR could not be read, which asks the owner.
 */
async function rangePulls(range: string): Promise<{ prs: RangePr[]; labels: string[] | null }> {
  const commits = (await git("rev-list", "--reverse", "--first-parent", range)).split("\n").filter((line) => line !== "");
  let readable = commits.length <= 200;
  const prs: RangePr[] = [];
  for (const sha of commits.slice(0, 200)) {
    const response = await github(`/commits/${sha}/pulls`);
    if (response === null || !response.ok) readable = false;
    const pull = response?.ok ? ((await response.json()) as { number?: number; title?: string; labels?: { name?: string }[] }[])[0] : undefined;
    const labels = (pull?.labels ?? []).flatMap((label) => (label.name ? [label.name] : []));
    const changes = await changesIn(`${sha}^..${sha}`);
    const own = classify(changes, labels);
    const title = pull?.title ?? (await git("log", "-1", "--format=%s", sha)).trim();
    prs.push({ row: { number: pull?.number ?? null, title, sha, reasons: own.deploy ? own.reasons : [], jobs: affectedJobs(changes) }, labels });
  }
  return { prs, labels: readable ? [...new Set(prs.flatMap((pr) => pr.labels))] : null };
}

/** Behavior 5: whether `head` still moves Prod forward from the newest tag (re-read: an approval can come late). */
async function order(head: string, base: string) {
  await git("fetch", "--quiet", "--tags", "origin", "main");
  return ordering({
    headIsOnMain: await succeeds("merge-base", "--is-ancestor", head, "origin/main"),
    tagIsAncestorOfHead: await succeeds("merge-base", "--is-ancestor", base, head),
    headEqualsTag: (await git("rev-parse", `${base}^{commit}`)).trim() === head,
  });
}

/** An environment as GitHub reports it, or null when it cannot be read. */
async function environment(name: string): Promise<unknown> {
  const response = await github(`/environments/${name}`);
  return response?.ok ? response.json() : null;
}

/** Behavior 12: one comment per PR of the range, once; a failure to comment never stops the promotion. */
async function commentOnPrs(prs: readonly RangePr[], needsOwner: boolean, waitMinutes: number | null): Promise<void> {
  const runUrl = `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY ?? ""}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`;
  for (const { row } of prs) {
    if (row.number === null) continue;
    const existing = await github(`/issues/${row.number}/comments?per_page=100`);
    const bodies = existing?.ok ? ((await existing.json()) as { body?: string }[]).map((comment) => comment.body ?? "") : [];
    const body = promotionComment({ row, existing: bodies, runUrl, needsOwner, waitMinutes });
    if (body === null) continue;
    const posted = await github(`/issues/${row.number}/comments`, { method: "POST", body: JSON.stringify({ body }), headers: { "content-type": "application/json" } });
    if (!posted?.ok) console.log(`::warning::could not comment on #${row.number} (${posted?.status ?? "no token"})`);
  }
}

async function commandClassify(): Promise<void> {
  const head = (await git("rev-parse", `${flag("head")}^{commit}`)).trim();
  await git("fetch", "--quiet", "--tags", "origin");
  const base = await baseTag();
  const order_ = await order(head, base);
  const changes = order_.proceed ? await changesIn(`${base}..${head}`) : [];
  const pulls = order_.proceed ? await rangePulls(`${base}..${head}`) : { prs: [], labels: [] };
  const result = classify(changes, pulls.labels);
  // Over-ask: a rule that matches one PR's own diff counts even when a later PR undid that file.
  const prReasons = pulls.prs.flatMap((pr) => pr.row.reasons.map((reason) => `${reason} (${pr.row.number === null ? pr.row.sha.slice(0, 7) : `#${pr.row.number}`})`));
  const reasons = [...result.reasons, ...prReasons.filter((reason) => !result.reasons.some((own) => reason.startsWith(own.split(":")[0]!)))];
  const deploy = order_.proceed && result.deploy;
  const needsOwner = deploy && reasons.length > 0;
  const on = process.env.PROD_AUTO_DEPLOY === "true";
  const environments = deploy ? { production: await environment("production"), productionAuto: await environment("production-auto") } : { production: null, productionAuto: null };
  const guard = deploy ? environmentGuard(needsOwner, environments) : { ok: true, reason: "" };
  const timer = (environments.productionAuto as { protection_rules?: { type?: string; wait_timer?: number }[] } | null)?.protection_rules?.find((rule) => rule.type === "wait_timer")?.wait_timer;
  const waitMinutes = typeof timer === "number" ? timer : null;
  const jobs = affectedJobs(changes);
  await output({ deploy: String(deploy), needs_owner: String(needsOwner), base, jobs: jobs.join(","), next_tag: nextPatchTag(await tags()) });
  await summary([
    !order_.proceed ? `### Nothing to promote\n${order_.reason}.`
      : !deploy ? `### Nothing to promote\nThe range \`${base}..${head.slice(0, 7)}\` changes no code path.`
        : promotionSummary({ head, base, needsOwner, rangeReasons: reasons, prs: pulls.prs.map((pr) => pr.row), jobs, waitMinutes }),
    guard.ok ? "" : `**${on ? "Stopped" : "Would stop"}:** ${guard.reason}.`,
    on ? "" : "_`PROD_AUTO_DEPLOY` is not `true`: this is a report only; nothing deploys._",
  ].filter((line) => line !== "").join("\n\n"));
  if (on && !guard.ok) throw new Error(`${guard.reason}. Set up the environment (docs/operations/release.md, "Automatic promotion").`);
  if (on && deploy) await commentOnPrs(pulls.prs, needsOwner, waitMinutes);
}

const getJson = async (url: string): Promise<unknown> => {
  const response = await getWithAccess(url, readAccessHeaders(process.env));
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  return response.json();
};

function digestDeps(target: Target, quiet: Window[]) {
  const { pages } = targets[target];
  const publisher = targets[target].publisher!;
  const token = process.env.VERIFY_TRIGGER_TOKEN ?? "";
  return {
    health: () => getJson(`${publisher}/health`),
    trigger: async () => {
      const response = await fetch(`${publisher}/digest/run`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
    zhDigest: async () => {
      try {
        const response = await getWithAccess(`${pages}/api/digest?projectId=apache-kafka&locale=zh-Hant`, readAccessHeaders(process.env));
        return { status: response.status, text: await response.text() };
      } catch {
        return null;
      }
    },
    now: () => Date.now(),
    sleep,
    quietUntil: (at: Date) => windowEnd(at, quiet),
    log: (line: string) => console.log(line),
  };
}

async function commandVerifyDev(): Promise<void> {
  const head = flag("head");
  const before = flag("before", false);
  const deployedAt = Date.parse(flag("deployed-at"));
  if (Number.isNaN(deployedAt)) throw new Error("--deployed-at needs an ISO time");
  const base = await baseTag();
  const jobs = affectedJobs(await changesIn(`${base}..${head}`));
  if (!jobs.includes("digest")) {
    await summary(`### Dev on-demand verification\nNo job with an on-demand verification is affected by \`${base}..${head.slice(0, 7)}\`.`);
    return;
  }
  if ((process.env.VERIFY_TRIGGER_TOKEN ?? "") === "") {
    const text = "The digest is affected, but the secret DEV_VERIFY_TRIGGER_TOKEN is not set, so no run was started.";
    if (process.env.PROD_AUTO_DEPLOY === "true") throw new Error(`${text} PROD_AUTO_DEPLOY is on, so this fails: an unverified digest change must not reach Prod.`);
    console.log(`::warning::${text}`);
    await summary(`### Dev on-demand verification\n**Skipped.** ${text}`);
    return;
  }
  // The run must have executed this code. When this push brought the change, that is any run after this deploy;
  // when an earlier push did (its CI run was cancelled or failed), any run that started after that commit.
  const paths = JOB_PATHS.digest!;
  const inPush = /^[0-9a-f]{40}$/u.test(before) && !/^0+$/u.test(before) && (await succeeds("cat-file", "-e", `${before}^{commit}`))
    ? affectedJobs(await changesIn(`${before}..${head}`)).includes("digest") : true;
  const since = inPush ? deployedAt : Number((await git("log", "-1", "--format=%ct", `${base}..${head}`, "--", ...paths)).trim()) * 1000;
  const findings = await verifyDigestRun(digestDeps("dev", (await windows()).development.digestOnDemand), { since, timeoutMs: VERIFY_TIMEOUT_MS, pollMs: POLL_MS });
  await summary(`### Dev on-demand verification: ${worst(findings)}\nA run that started at or after ${new Date(since).toISOString()} counts.\n\n${findingsTable(findings)}`);
  if (worst(findings) !== "pass") process.exit(1);
}

async function commandWaitWindow(): Promise<void> {
  const end = windowEnd(new Date(), (await windows()).production.deploy);
  if (end === null) { console.log("outside every Prod deploy window"); return; }
  console.log(`inside a Prod deploy window; waiting until ${end.toISOString()}`);
  await sleep(end.getTime() - Date.now() + 1_000);
}

// --- Cloudflare: what is live now, and how to return to it ---------------------------------------

interface Snapshot {
  readonly takenAt: string;
  readonly workerVersionId: string;
  readonly pagesDeploymentId: string;
  readonly components: Component[] | null;
  readonly pagesRootOk: boolean;
  readonly feedOk: boolean;
}

async function workerVersion(): Promise<string> {
  const status = JSON.parse(await run(["bunx", "wrangler", "deployments", "status", "--json", "-c", "wrangler.production.jsonc"], workerDir)) as { versions?: { version_id?: string; percentage?: number }[] };
  const full = (status.versions ?? []).filter((version) => version.percentage === 100 && typeof version.version_id === "string");
  if (full.length !== 1) throw new Error("the Prod Worker is not on exactly one version at 100 %; not touching it");
  return full[0]!.version_id!;
}

async function cloudflare(path: string, method = "GET"): Promise<unknown> {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  const token = process.env.CLOUDFLARE_API_TOKEN ?? "";
  if (account === "" || token === "") throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${PAGES_PROJECT}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  const body = (await response.json().catch(() => null)) as { success?: boolean; result?: unknown } | null;
  if (!response.ok || body?.success !== true) throw new Error(`Cloudflare Pages API ${method} ${path === "" ? "/" : path.split("?")[0]} -> ${response.status}`);
  return body.result;
}

/** The Prod Pages deployment that serves the production domain now (after any rollback, the one rolled back to). */
async function pagesLive(): Promise<string> {
  const id = ((await cloudflare("")) as { canonical_deployment?: { id?: unknown } | null }).canonical_deployment?.id;
  if (typeof id !== "string") throw new Error(`the Pages project ${PAGES_PROJECT} reports no live production deployment`);
  return id;
}

async function pagesChecks(): Promise<{ rootOk: boolean; feedOk: boolean }> {
  const { pages } = targets.prod;
  const rootOk = await fetch(`${pages}/`).then(async (response) => response.ok && (await response.text()).includes('id="app"')).catch(() => false);
  const feedOk = await getJson(`${pages}/api/feed`).then((feed) => typeof (feed as { metadata?: { manifest?: { releaseId?: unknown } } }).metadata?.manifest?.releaseId === "string").catch(() => false);
  return { rootOk, feedOk };
}

/** Behaviors 5 and 8: re-check the order after any approval wait, then record what is live, the rollback target of both parts. */
async function commandSnapshot(): Promise<void> {
  const head = (await git("rev-parse", `${flag("head")}^{commit}`)).trim();
  await git("fetch", "--quiet", "--tags", "origin");
  const base = await baseTag();
  const order_ = await order(head, base);
  if (!order_.proceed) {
    await output({ proceed: "false" });
    await summary(`### Not deployed\n${order_.reason} (re-checked after the approval wait). Nothing changed on Prod.`);
    return;
  }
  // Fail closed: without both rollback targets nothing deploys.
  const [workerVersionId, pagesDeploymentId, health, pages] = await Promise.all([
    workerVersion(), pagesLive(), getJson(`${targets.prod.publisher}/health`).catch(() => null), pagesChecks(),
  ]);
  const snapshot: Snapshot = { takenAt: new Date().toISOString(), workerVersionId, pagesDeploymentId, components: componentsOf(health), pagesRootOk: pages.rootOk, feedOk: pages.feedOk };
  await writeFile(flag("out"), JSON.stringify(snapshot, null, 2));
  await output({ proceed: "true", since: snapshot.takenAt });
  await summary(`### Before the deploy\nLive now: Worker version \`${workerVersionId}\`, Pages deployment \`${pagesDeploymentId}\`. A rollback returns to these.`);
}

async function commandVerify(): Promise<void> {
  const snapshot = await readJson<Snapshot>(flag("snapshot"));
  const head = flag("head");
  const base = flag("base");
  const since = Date.parse(flag("since"));
  if (Number.isNaN(since)) throw new Error("--since needs an ISO time");
  // A Worker that was just replaced can answer `unknown` for a moment; a regression must hold for 3 minutes.
  const settleUntil = Date.now() + 3 * 60_000;
  let findings: Finding[] = [];
  let components: Component[] | null = null;
  for (;;) {
    const [health, pages] = await Promise.all([getJson(`${targets.prod.publisher}/health`).catch(() => null), pagesChecks()]);
    components = componentsOf(health);
    findings = [
      health === null ? { check: "health", verdict: "regressed" as const, detail: "GET /health did not answer 200 with JSON" } : { check: "health", verdict: "pass" as const, detail: "GET /health answered 200" },
      ...(health === null ? [] : judgeComponents(snapshot.components, components)),
      judgeBeforeAfter("pages.root", snapshot.pagesRootOk, pages.rootOk, "GET / answers 200 with the app shell"),
      judgeBeforeAfter("pages.feed", snapshot.feedOk, pages.feedOk, "GET /api/feed answers 200 with a release"),
    ];
    if (worst(findings) === "pass" || Date.now() >= settleUntil) break;
    await sleep(POLL_MS);
  }
  if (worst(findings) === "pass" && affectedJobs(await changesIn(`${base}..${head}`)).includes("digest")) {
    findings.push(...await verifyDigestRun(digestDeps("prod", (await windows()).production.deploy), { since, timeoutMs: VERIFY_TIMEOUT_MS, pollMs: POLL_MS }));
  }
  const verdict = worst(findings);
  await writeFile(flag("findings"), JSON.stringify({ findings, components }, null, 2));
  await output({ verdict });
  await summary(`### Prod verification: ${verdict}\n${findingsTable(findings)}${verdict === "undetermined" ? "\n\nNot rolled back: nothing shows the deploy broke Prod, and nothing proves it works. The new code stays on Prod without a record tag. See docs/operations/release.md, \"When a promotion is red\"." : ""}`);
  if (verdict !== "pass") process.exit(1);
}

async function commandRollback(): Promise<void> {
  const snapshot = await readJson<Snapshot>(flag("snapshot"));
  const live = {
    worker: await workerVersion().catch(() => null),
    pages: await pagesLive().catch(() => null),
  };
  const parts = rollbackTargets({ worker: snapshot.workerVersionId, pages: snapshot.pagesDeploymentId }, live);
  const done: string[] = [];
  const failed: string[] = [];
  if (!parts.includes("pages")) done.push(`Pages: still on deployment \`${snapshot.pagesDeploymentId}\`; nothing to roll back`);
  else {
    try {
      await cloudflare(`/deployments/${snapshot.pagesDeploymentId}/rollback`, "POST");
      done.push(`Pages: rolled back to deployment \`${snapshot.pagesDeploymentId}\``);
    } catch (error) {
      failed.push(`Pages: ${error instanceof Error ? error.message : String(error)}. By hand: Cloudflare dashboard → Workers & Pages → ${PAGES_PROJECT} → Deployments → \`${snapshot.pagesDeploymentId}\` → Rollback to this deployment`);
    }
  }
  if (!parts.includes("worker")) done.push(`Worker: still on version \`${snapshot.workerVersionId}\`; nothing to roll back`);
  else {
    try {
      await run(["bunx", "wrangler", "rollback", snapshot.workerVersionId, "-c", "wrangler.production.jsonc", "-m", "Spec 031: automatic rollback after a failed promotion", "-y"], workerDir);
      done.push(`Worker: rolled back to version \`${snapshot.workerVersionId}\``);
    } catch (error) {
      // A Durable Object migration between the two versions makes this impossible (Cloudflare "Rollbacks"); Behavior 2 asks the owner before such a deploy.
      failed.push(`Worker: ${error instanceof Error ? error.message : String(error)}. By hand: \`cd apps/data-publisher-worker && bunx wrangler rollback ${snapshot.workerVersionId} -c wrangler.production.jsonc\`; if a migration blocks it, fix forward`);
    }
  }
  await summary(`### Rollback${failed.length > 0 ? ": INCOMPLETE" : ""}\n${[...done, ...failed].map((line) => `- ${line}`).join("\n")}\n\nData is not rolled back (ADR-0010 pointers stay manual). If the failed promotion ran a digest, the published digest may come from the new code until the next run.`);
  if (failed.length > 0) process.exit(1);
}

async function commandTag(): Promise<void> {
  const head = flag("head");
  const base = flag("base");
  const { findings, components } = await readJson<{ findings: Finding[]; components: Component[] | null }>(flag("findings"));
  const tag = nextPatchTag(await tags());
  const line = evidenceLine({ tag, sha: head, base, findings, components });
  await git("-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com", "tag", "-a", tag, "-m", line, head);
  await git("push", "origin", tag);
  await output({ tag });
  await summary(`### Promoted\n${line}`);
}

const commands: Readonly<Record<string, () => Promise<void>>> = {
  classify: commandClassify, "verify-dev": commandVerifyDev, "wait-window": commandWaitWindow, snapshot: commandSnapshot, verify: commandVerify, rollback: commandRollback, tag: commandTag,
};

const command = commands[process.argv[2] ?? ""];
if (command === undefined) {
  console.error(`usage: bun scripts/release/promote.ts <${Object.keys(commands).join("|")}> …`);
  process.exit(2);
}
command().catch((error: unknown) => {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
