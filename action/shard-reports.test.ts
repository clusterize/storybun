import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shardReports } from "./shard-reports.ts";

describe("shardReports", () => {
  let dir: string;

  beforeAll(async () => {
    // Two splits in one workflow: the default name, and one whose name
    // starts with it. The merge job's download glob matches both.
    dir = await mkdtemp(join(tmpdir(), "storybun-shard-reports-"));
    for (const name of [
      "storybun-shard-1-of-2",
      "storybun-shard-2-of-2",
      "storybun-shard-docs-1-of-2",
      "storybun-shard-docs-2-of-2",
      "storybun-shard-3-of-3-1-of-2",
    ]) {
      await Bun.write(join(dir, name, "report.json"), "{}\n");
    }
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("takes only the artifacts of its own split", async () => {
    expect(await shardReports(dir, "storybun-shard")).toEqual([
      join(dir, "storybun-shard-1-of-2", "report.json"),
      join(dir, "storybun-shard-2-of-2", "report.json"),
    ]);
    expect(await shardReports(dir, "storybun-shard-docs")).toEqual([
      join(dir, "storybun-shard-docs-1-of-2", "report.json"),
      join(dir, "storybun-shard-docs-2-of-2", "report.json"),
    ]);
  });

  test("finds nothing when nothing was downloaded", async () => {
    expect(await shardReports(join(dir, "missing"), "storybun-shard")).toEqual([]);
  });
});
