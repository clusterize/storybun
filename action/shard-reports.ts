// Finds the report.json of every shard of one split among the downloaded
// artifacts and prints their paths, one per line. The download matches a
// glob, which also takes in another split whose `shard-artifact` starts with
// this one's (`storybun-shard` and `storybun-shard-docs`); only directories
// named exactly `<prefix>-<i>-of-<n>` count.
// Env: SHARD_REPORTS (the download directory), SHARD_ARTIFACT (the prefix).
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The report.json paths of this split's artifacts, by shard index. */
export async function shardReports(dir: string, prefix: string): Promise<string[]> {
  const shape = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)-of-\\d+$`);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, match: shape.exec(name) }))
    .filter(({ name, match }) => match && existsSync(join(dir, name, "report.json")))
    .sort((a, b) => Number(a.match![1]) - Number(b.match![1]))
    .map(({ name }) => join(dir, name, "report.json"));
}

if (import.meta.main) {
  const { SHARD_REPORTS, SHARD_ARTIFACT } = process.env;
  if (!SHARD_REPORTS || !SHARD_ARTIFACT) throw new Error("SHARD_REPORTS and SHARD_ARTIFACT must be set");
  for (const path of await shardReports(SHARD_REPORTS, SHARD_ARTIFACT)) console.log(path);
}
