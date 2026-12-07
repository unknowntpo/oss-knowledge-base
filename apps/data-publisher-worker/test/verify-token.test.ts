// Spec 031 Behavior 3: the restricted VERIFY_TRIGGER_TOKEN opens only a real `POST /digest/run`, at most one a UTC day
// and never within 60 minutes of the last run's end. The manual token keeps every route and no limit.
import { expect, test } from "bun:test";
import { DigestRunner, VERIFY_DAILY_RUNS, VERIFY_MIN_GAP_MS, type DigestStorage } from "../src/digest/runner";
import worker from "../src/index";
import { KAFKA_DIGEST_PROFILE } from "@oss-knowledge-base/reference-pipeline";

const MANUAL = "manual-under-test";
const VERIFY = "verify-under-test";

function env(overrides: Record<string, unknown> = {}) {
  const log: string[] = [];
  const stub = (body: unknown) => ({
    idFromName: (name: string) => name,
    get: () => ({ fetch: async (url: string, init?: RequestInit) => { log.push(`${init?.method ?? "GET"} ${url}`); return Response.json(body, { status: url.includes("/run") ? 202 : 200 }); } }),
  });
  return {
    log,
    env: {
      PUBLICATION_ENVIRONMENT: "development", MANUAL_TRIGGER_TOKEN: MANUAL, VERIFY_TRIGGER_TOKEN: VERIFY, DIGEST_ENABLED: "true",
      PIPELINE_STATE: stub({ environment: "development", running: false }), DIGEST_RUN: stub({ running: false }),
      COST_GUARD_STATE: stub({ refuse: false }), REVIEW_QUEUE_RUN: stub({}), GITHUB_REVIEWS_RUN: stub({}), IDENTITY_LINKS_RUN: stub({}),
      KIP_PAGES_RUN: stub({}), SEARCH_EMBEDDING_RUN: stub({}), SRE_AGENT_RUN: stub({}), IDENTITY_BACKFILL_RUN: stub({}),
      OSS_KB_BUCKET: { get: async () => null },
      ...overrides,
    },
  };
}
const post = (path: string, token: string, environment: unknown) =>
  worker.fetch(new Request(`https://data.example${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), environment as never);

const ROUTES = [
  "/run", "/digest/run?dryRun=1", "/cost-guard/check", "/cost-guard/reset", "/review-queue/run", "/github-reviews/run", "/github-reviews/backfill",
  "/github-reviews/refresh-areas", "/identity-links/run", "/kip-pages/run", "/search-embedding/run", "/sre-agent/run", "/sre-agent/drill", "/identity-backfill/run",
];

test("PP1: the verify token starts a real digest run and opens no other route, not even a dry run", async () => {
  const { env: environment, log } = env();
  expect((await post("/digest/run", VERIFY, environment)).status).toBe(202);
  expect(log).toEqual(["POST https://digest.internal/run?verify=1"]);
  // 401, or 404 where the route's job is off in this environment: either way nothing reaches a job.
  for (const path of ROUTES) expect([401, 404]).toContain((await post(path, VERIFY, environment)).status);
  expect(log).toHaveLength(1);
  // Positive control: the manual token still opens the same routes, without the verify limits.
  expect((await post("/digest/run", MANUAL, environment)).status).toBe(202);
  expect((await post("/digest/run?dryRun=1", MANUAL, environment)).status).toBe(202);
  expect(log.slice(1)).toEqual(["POST https://digest.internal/run", "POST https://digest.internal/run?dryRun=1"]);
});

test("PP1: a blank verify secret matches nothing, and a verify secret equal to the manual one is not a verify token", async () => {
  const blank = env({ VERIFY_TRIGGER_TOKEN: "  " });
  expect((await post("/digest/run", "", blank.env)).status).toBe(401);
  expect((await post("/digest/run", "  ", blank.env)).status).toBe(401);
  const same = env({ VERIFY_TRIGGER_TOKEN: MANUAL });
  expect((await post("/digest/run", MANUAL, same.env)).status).toBe(202);
  expect(same.log).toEqual(["POST https://digest.internal/run"]);
});

class MemoryStorage implements DigestStorage {
  readonly values = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string) { return this.values.get(key) as T | undefined; }
  async put(key: string, value: unknown) { this.values.set(key, value); }
  async delete(key: string) { return this.values.delete(key); }
  async getAlarm() { return this.alarm; }
  async setAlarm(time: number) { this.alarm = time; }
}

function runner(startsAt: string, lastRunEnd?: string) {
  let clock = Date.parse(startsAt);
  const storage = new MemoryStorage();
  if (lastRunEnd !== undefined) storage.values.set("lastRun", { ok: true, completedAt: lastRunEnd });
  const instance = new DigestRunner({
    storage, bucket: {} as never, profile: KAFKA_DIGEST_PROFILE, environment: "development", enabled: true,
    now: () => new Date(clock), delay: async () => {}, publisherBusy: async () => false,
  });
  // The alarm ran: the run ends now.
  const finish = () => { storage.alarm = null; storage.values.set("lastRun", { ok: true, completedAt: new Date(clock).toISOString() }); };
  return { instance, storage, finish, advance: (ms: number) => { clock += ms; } };
}

test("PP2: one verify run a UTC day; the next day accepts one again", async () => {
  expect(VERIFY_DAILY_RUNS).toBe(1);
  const digest = runner("2026-12-07T04:55:00Z", "2026-12-06T22:49:00Z");
  expect((await digest.instance.request(false, true)).status).toBe(202);
  digest.finish();
  digest.advance(2 * VERIFY_MIN_GAP_MS);
  expect(await digest.instance.request(false, true)).toEqual({ status: 409, body: { ok: false, skipped: "verify-daily-limit" } });
  // Positive control: the manual token is not counted or limited.
  const manual = await digest.instance.request(false);
  expect(manual.status).toBe(202);
  digest.finish();
  digest.advance(24 * 60 * 60_000);
  expect((await digest.instance.request(false, true)).status).toBe(202);
});

test("PP2: a verify run within 60 minutes of the last run's end is refused with the time it may retry; the refusal is not counted", async () => {
  expect(VERIFY_MIN_GAP_MS).toBe(60 * 60_000);
  const digest = runner("2026-12-06T23:30:00Z", "2026-12-06T22:49:00Z");
  expect(await digest.instance.request(false, true)).toEqual({ status: 409, body: { ok: false, skipped: "verify-too-soon", retryAfter: "2026-12-06T23:49:00.000Z" } });
  expect(digest.storage.values.get("verify:2026-12-06")).toBeUndefined();
  digest.advance(19 * 60_000);
  expect((await digest.instance.request(false, true)).status).toBe(202);
});

test("PP2: a verify request while a run is pending is answered already-running and not counted", async () => {
  const digest = runner("2026-12-07T04:55:00Z");
  expect((await digest.instance.request(false)).status).toBe(202);
  expect(await digest.instance.request(false, true)).toEqual({ status: 409, body: { ok: false, skipped: "already-running" } });
  expect(digest.storage.values.get("verify:2026-12-07")).toBeUndefined();
});
