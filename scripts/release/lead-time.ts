// Spec 031 Behavior 10: lead time from merge to Prod, and how far `main` is ahead of Prod.
//
//   bun run release:lead-time                      # the table per Prod tag, then what main still holds
//   bun run release:lead-time -- --check --max-days 3   # exit 1 when a code commit has waited longer
//
// Lead time of a commit = the tag's creation time − the commit's committer time (squash merges: the merge time).
// Only code commits count (CODE_PATHS). Reads git only; needs the tags and full history (fetch-depth: 0).
import { execFile } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { promisify } from "node:util";
import { CODE_PATHS, drift, formatRows, leadTimeRows, newestTag, type TagTimes } from "./promotion";


const exec = promisify(execFile);
const git = async (...args: string[]): Promise<string> => (await exec("git", args, { maxBuffer: 64 * 1024 * 1024 })).stdout;

const commitTimes = async (range: string): Promise<number[]> =>
  (await git("log", "--format=%ct", range, "--", ...CODE_PATHS.map((path) => path.replace(/\/$/u, "")))).split("\n").filter((line) => line !== "").map((line) => Number(line) * 1000);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const check = argv.includes("--check");
  const maxFlag = argv.indexOf("--max-days");
  const maxDays = maxFlag === -1 ? 3 : Number(argv[maxFlag + 1]);
  if (!Number.isFinite(maxDays) || maxDays <= 0) throw new Error("--max-days needs a positive number");
  const refFlag = argv.indexOf("--ref");
  const ref = refFlag === -1 ? "origin/main" : argv[refFlag + 1]!;

  const refs = (await git("for-each-ref", "--sort=creatordate", "--format=%(refname:short) %(creatordate:unix)", "refs/tags/v*")).split("\n").filter((line) => line !== "");
  const tags = refs.map((line) => { const [tag, seconds] = line.split(" "); return { tag: tag!, taggedAt: Number(seconds) * 1000 }; });
  if (tags.length === 0) throw new Error("no v* tag found; fetch the tags first (git fetch --tags)");
  const rows: TagTimes[] = [];
  for (const [index, { tag, taggedAt }] of tags.entries()) {
    rows.push({ tag, taggedAt, commitTimes: await commitTimes(index === 0 ? tag : `${tags[index - 1]!.tag}..${tag}`) });
  }
  const newest = newestTag(tags.map((entry) => entry.tag)) ?? tags.at(-1)!.tag;
  const ahead = drift(await commitTimes(`${newest}..${ref}`), Date.now(), maxDays);
  const summary = ahead.commits === 0
    ? `\`${ref}\` holds no code commit that is not on Prod (\`${newest}\`).`
    : `\`${ref}\` is ${ahead.commits} code commit(s) ahead of Prod (\`${newest}\`); the oldest has waited ${ahead.oldestDays} days (limit ${maxDays}).`;
  const text = check ? summary : `${formatRows(leadTimeRows(rows))}\n\n${summary}`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (check && ahead.over) {
    console.error(`::error::main is ahead of Prod by more than ${maxDays} days. See docs/operations/release.md, "When the drift check is red".`);
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
});
