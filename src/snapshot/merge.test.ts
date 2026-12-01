import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { cp, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "path";
import type { ReportEntry, SnapshotReport } from "./report-model.ts";
import { mergeReports } from "./merge.ts";

const repoRoot = join(import.meta.dir, "..", "..");

function entry(storyKey: string, status: ReportEntry["status"]): ReportEntry {
  return {
    storyKey,
    mode: "light",
    viewport: { width: 320, height: 200 },
    status,
    diffPercent: status === "changed" ? 5 : status === "pass" ? 0 : null,
    dimensions: { baseline: null, actual: null },
    files: { baseline: `${storyKey}-light.png`, actual: null, diff: null },
    error: null,
  };
}

function shardReport(index: number, total: number, results: ReportEntry[], unchanged = 0, plan = "plan"): SnapshotReport {
  const exitCode = results.some((r) => r.status === "changed" || r.status === "capture-failed") ? 1 : 0;
  return {
    version: 1,
    generatedAt: "2026-12-01T10:00:00.000Z",
    outDir: "__snapshots__",
    commit: "0123456789abcdef",
    images: "review",
    shard: { index, total, plan },
    summary: { total: results.length, passed: 0, changed: 0, new: 0, removed: 0, captureFailed: 0, updated: 0, unchanged, exitCode },
    config: { threshold: 0.1, maxDiffPixels: 0, viewports: [{ width: 320, height: 200 }], modes: ["light"], clock: null, locale: "en-US", timezoneId: "UTC" },
    results,
  };
}

describe("mergeReports", () => {
  test("concatenates the shards' entries in report order and counts them once", () => {
    const merged = mergeReports(
      [
        shardReport(2, 2, [entry("B--Story", "changed"), entry("D--Story", "pass")]),
        shardReport(1, 2, [entry("A--Story", "pass"), entry("C--Story", "new")], 40),
      ],
      new Date("2026-12-01T11:00:00.000Z"),
    );
    expect(merged.results.map((r) => r.storyKey)).toEqual(["A--Story", "B--Story", "C--Story", "D--Story"]);
    expect(merged.summary).toEqual({
      total: 4,
      passed: 2,
      changed: 1,
      new: 1,
      removed: 0,
      captureFailed: 0,
      updated: 0,
      unchanged: 40,
      exitCode: 1,
    });
    expect(merged.generatedAt).toBe("2026-12-01T11:00:00.000Z");
    expect("shard" in merged).toBe(false);
  });

  test("refuses anything but every shard of one run, each once", () => {
    const one = shardReport(1, 3, [entry("A--Story", "pass")]);
    const two = shardReport(2, 3, [entry("B--Story", "pass")]);
    const three = shardReport(3, 3, []);
    expect(() => mergeReports([])).toThrow("No reports");
    expect(() => mergeReports([one, three])).toThrow("Missing the report of shard 2/3");
    expect(() => mergeReports([one, two, two, three])).toThrow("Shard 2/3 is there twice");
    expect(() => mergeReports([one, two, shardReport(3, 4, [])])).toThrow("split differently");
    expect(() => mergeReports([one, two, shardReport(3, 3, [], 0, "other")])).toThrow("started from other captures or baselines");
    expect(() => mergeReports([one, two, { ...three, commit: "fedcba" }])).toThrow("differs from shard 1/3 in `commit`");
    expect(() => mergeReports([one, two, shardReport(3, 3, [entry("A--Story", "pass")])])).toThrow(
      "A--Story is in more than one shard's report",
    );
    const { shard: _, ...unsharded } = one;
    expect(() => mergeReports([unsharded])).toThrow("not written by a sharded run");
  });
});

/**
 * A run split over three shards, each starting from the same baselines as a
 * machine of its own would, merged, against the same run unsharded. The
 * project has a story of every outcome: changed, new, removed, capture
 * failed, passed and unchanged, with two modes sharing a page.
 */
describe("a sharded run merges into the report of the unsharded run", () => {
  let dir: string;
  let snapshots: string;
  let pristine: string;

  async function cli(...args: string[]): Promise<number> {
    const child = Bun.spawn(["bun", join(repoRoot, "src", "cli.ts"), ...args], {
      cwd: dir,
      stdout: "ignore",
      stderr: "inherit",
    });
    return child.exited;
  }

  /** Puts the baselines back as they were before any run compared against them. */
  async function restoreBaselines() {
    await rm(snapshots, { recursive: true, force: true });
    await cp(pristine, snapshots, { recursive: true });
  }

  async function readReport(path: string): Promise<SnapshotReport> {
    return (await Bun.file(join(dir, path)).json()) as SnapshotReport;
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "storybun-shards-"));
    snapshots = join(dir, "__snapshots__");
    pristine = join(dir, "pristine");
    await symlink(join(repoRoot, "node_modules"), join(dir, "node_modules"));
    await Bun.write(join(dir, "package.json"), `{ "name": "fixture" }\n`);
    await Bun.write(
      join(dir, "storybun.config.ts"),
      `export default { snapshot: { viewports: [{ width: 320, height: 200 }], concurrency: 2, settleTimeout: 5000,
        modes: { light: { colorScheme: "light" }, dark: { colorScheme: "dark" } }, switchModesInPage: true } };\n`,
    );
    const label = (text: string, color: string) =>
      `export const ${text} = () => <p style={{ color: "${color}", background: "#eee", margin: 0 }}>${text}</p>;\n`;
    await Bun.write(join(dir, "card.tsx"), card("#2563eb"));
    await Bun.write(join(dir, "card.stories.tsx"), `import { Card } from "./card";\nexport const Filled = () => <Card />;\n`);
    await Bun.write(
      join(dir, "label.stories.tsx"),
      label("Plain", "#111") + label("Bold", "#000") + label("Muted", "#666") + label("Wide", "#333"),
    );
    expect(await cli("snapshot", "--update", "--quiet")).toBe(0);

    // changed: both modes of the card
    await Bun.write(join(dir, "card.tsx"), card("#dc2626"));
    // new: a baseline that is gone, captured with its page's other mode
    await unlink(join(snapshots, "Label--Bold-dark.png"));
    // removed: a baseline no story produces
    await cp(join(snapshots, "Label--Plain-light.png"), join(snapshots, "Gone--Story-light.png"));
    // capture failed: a story that paints one flat colour
    await Bun.write(
      join(dir, "blank.stories.tsx"),
      `export const Empty = () => <div style={{ width: 40, height: 40, background: "#fff" }} />;\n`,
    );
    await cp(snapshots, pristine, { recursive: true });
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function card(color: string): string {
    return `export const Card = () => <div style={{ width: 120, height: 60, background: "${color}", color: "#fff" }}>card</div>;\n`;
  }

  test("same entries, same counts, same exit code", async () => {
    const fullExit = await cli("snapshot", "--quiet", "--json", "reports/full.json", "--report-images", "review");
    const full = await readReport("reports/full.json");
    expect(full.summary).toMatchObject({ changed: 2, new: 1, removed: 1, captureFailed: 2, passed: 1, unchanged: 6 });

    const shardFiles: string[] = [];
    for (const index of [1, 2, 3]) {
      await restoreBaselines();
      const file = `reports/shard-${index}.json`;
      await cli("snapshot", "--quiet", "--shard", `${index}/3`, "--json", file, "--report-images", "review");
      shardFiles.push(file);
    }

    // Each shard took a share; none took everything.
    const shards = await Promise.all(shardFiles.map(readReport));
    const captured = (r: SnapshotReport) => r.results.filter((e) => e.status !== "removed").length;
    for (const shard of shards) expect(captured(shard)).toBeLessThan(captured(full));
    expect(shards.map((s) => s.summary.unchanged)).toEqual([6, 0, 0]);

    await rm(join(snapshots, "report.json"), { force: true });
    const mergeExit = await cli("snapshot", "merge", ...shardFiles);
    expect(mergeExit).toBe(fullExit);
    const merged = await readReport("__snapshots__/report.json");
    expect(existsSync(join(snapshots, "report.html"))).toBe(true);

    const { generatedAt: _a, ...mergedRest } = merged;
    const { generatedAt: _b, ...fullRest } = full;
    expect(mergedRest).toEqual(fullRest);
  }, 120_000);

  test("shards that compared against different baselines do not merge", async () => {
    // Under --all every shard selects every capture whatever its baselines
    // say, so only the baselines' bytes can tell the shards apart.
    const shardFiles: string[] = [];
    for (const index of [1, 2, 3]) {
      await restoreBaselines();
      if (index === 3) {
        await cp(join(snapshots, "Label--Wide-light.png"), join(snapshots, "Label--Plain-light.png"));
      }
      const file = `reports/all-${index}.json`;
      await cli("snapshot", "--quiet", "--all", "--shard", `${index}/3`, "--json", file);
      shardFiles.push(file);
    }
    const plans = await Promise.all(shardFiles.map(async (f) => (await readReport(f)).shard!.plan));
    expect(plans[0]).toBe(plans[1]!);
    expect(plans[2]).not.toBe(plans[0]!);
    expect(await cli("snapshot", "merge", ...shardFiles)).toBe(1);
  }, 120_000);

  test("--shard cannot be combined with --update", async () => {
    expect(await cli("snapshot", "--quiet", "--update", "--shard", "1/2")).toBe(1);
  }, 30_000);
});
