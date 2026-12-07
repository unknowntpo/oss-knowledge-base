/**
 * Spec 031 PP3, PP5: which ranges deploy, which ask the owner, and which jobs get an on-demand run. The single source for
 * `prod-promotion.test.ts` and for the test plan in docs/specs/031-prod-promotion/spec.md (`bun run docs:test-plan`).
 * Rows marked "real" are commits of `v0.3.9..b465df9` (2026-12-07); the others are constructed.
 * `changes` is `git diff --name-status` (A added, M modified, D deleted); `labels` null = the labels could not be read.
 */
export const testPlanRows = [
  { id: "PP3", case: "real: #191, #195, #199 (docs only)", changes: "M docs/operations/release.md", labels: "none", deploy: false, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "real: #193 /health alarmAt", changes: "M apps/data-publisher-worker/src/health.ts; M apps/data-publisher-worker/src/index.ts; M packages/sre-agent/src/bundle.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "real: #192 cost guard budget", changes: "M apps/data-publisher-worker/src/cost-guard/evaluate.ts; M apps/data-publisher-worker/src/cost-guard/guard.ts", labels: "none", deploy: true, owner: true, rule: "flag-default, cost", jobs: "—" },
  { id: "PP3", case: "real: #194 SRE agent daily USD cap", changes: "M packages/sre-agent/src/state.ts", labels: "none", deploy: true, owner: true, rule: "cost", jobs: "—" },
  { id: "PP3", case: "real: #203 translator model", changes: "M apps/data-publisher-worker/src/digest/run.ts; M apps/data-publisher-worker/src/signals/profile.ts; M packages/reference-pipeline/src/digest/estimate.ts", labels: "none", deploy: true, owner: true, rule: "flag-default, cost", jobs: "digest" },
  { id: "PP3", case: "UI copy change", changes: "M apps/web/src/App.vue", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "Prod Worker config (flag, cron, binding, migration)", changes: "M apps/data-publisher-worker/wrangler.production.jsonc", labels: "none", deploy: true, owner: true, rule: "prod-config", jobs: "—" },
  { id: "PP3", case: "Dev Worker config only", changes: "M apps/data-publisher-worker/wrangler.development.jsonc", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "retention (deletes R2 objects)", changes: "M apps/data-publisher-worker/src/retention/run.ts", labels: "none", deploy: true, owner: true, rule: "deletes-data", jobs: "—" },
  { id: "PP3", case: "new Pages Function route", changes: "A apps/web/functions/api/members.ts", labels: "none", deploy: true, owner: true, rule: "new-public-surface", jobs: "—" },
  { id: "PP3", case: "new shared helper of the Pages Functions", changes: "A apps/web/functions/_shared/cache.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "existing Pages Function changed", changes: "M apps/web/functions/api/feed.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
  { id: "PP3", case: "a workflow (credentials, the deploy itself)", changes: "M .github/workflows/ci.yml", labels: "none", deploy: true, owner: true, rule: "promotion-machinery", jobs: "—" },
  { id: "PP3", case: "the promotion rules", changes: "M scripts/release/promotion.ts", labels: "none", deploy: true, owner: true, rule: "promotion-machinery", jobs: "—" },
  { id: "PP3", case: "the deploy windows", changes: "M docs/process/deploy-windows.json", labels: "none", deploy: false, owner: false, rule: "promotion-machinery", jobs: "—" },
  { id: "PP3", case: "code change, a PR in the range labelled needs-owner", changes: "M apps/web/src/App.vue", labels: "needs-owner", deploy: true, owner: true, rule: "label", jobs: "—" },
  { id: "PP3", case: "code change, labels could not be read", changes: "M apps/web/src/App.vue", labels: null, deploy: true, owner: true, rule: "labels-unknown", jobs: "—" },
  { id: "PP3", case: "docs only, labelled needs-owner", changes: "M docs/specs/031-prod-promotion/spec.md", labels: "needs-owner", deploy: false, owner: false, rule: "label", jobs: "—" },
  { id: "PP5", case: "digest runner changed", changes: "M apps/data-publisher-worker/src/digest/runner.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "digest" },
  { id: "PP5", case: "digest pipeline changed", changes: "M packages/reference-pipeline/src/digest/translate.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "digest" },
  { id: "PP5", case: "digest page changed (no run needed)", changes: "M apps/web/functions/api/digest.ts", labels: "none", deploy: true, owner: false, rule: "—", jobs: "—" },
];

export type PromotionCase = (typeof testPlanRows)[number];
