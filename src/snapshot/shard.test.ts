import { describe, test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "path";
import { parseShard, partition, planHash } from "./shard.ts";

describe("parseShard", () => {
  test("reads <index>/<total>, 1-based", () => {
    expect(parseShard("1/1")).toEqual({ index: 1, total: 1 });
    expect(parseShard("3/8")).toEqual({ index: 3, total: 8 });
  });

  test("refuses anything that does not name one of the shards", () => {
    for (const value of ["", "2", "0/4", "5/4", "1/0", "-1/4", "1/4/2", "a/b", "1.5/4"]) {
      expect(() => parseShard(value)).toThrow("Invalid --shard");
    }
  });
});

/**
 * Groups as a run hands them over: one per page load, holding the captures
 * taken on it. Every third story has a light and a dark capture on one page,
 * the rest one capture each.
 */
function visits(count: number): string[][] {
  return Array.from({ length: count }, (_, i) => {
    const name = `Story${String(i).padStart(4, "0")}`;
    return i % 3 === 0 ? [`${name}-light.png`, `${name}-dark.png`] : [`${name}.png`];
  });
}

function split(groups: string[][], total: number): string[][][] {
  return partition(groups, total, (g) => g[0]!, (g) => g.length);
}

/** Deterministic shuffle, so a failure reproduces. */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe("partition", () => {
  test("every capture lands in exactly one shard, with the captures of its page", () => {
    const groups = visits(250);
    for (const total of [1, 2, 3, 4, 7, 8]) {
      const shards = split(groups, total);
      expect(shards).toHaveLength(total);
      const placed = shards.flat();
      // The groups themselves are handed back, each once, never split or copied.
      expect(placed).toHaveLength(groups.length);
      expect(new Set(placed).size).toBe(groups.length);
      expect(placed.every((g) => groups.includes(g))).toBe(true);
    }
  });

  test("every shard computes the same split, whatever order it planned the captures in", () => {
    const groups = visits(250);
    const reference = split(groups, 4);
    for (const seed of [1, 2, 3]) {
      expect(split(shuffled(groups, seed), 4)).toEqual(reference);
    }
  });

  test("shards differ by at most one page's captures", () => {
    for (const total of [2, 3, 4, 8]) {
      const loads = split(visits(250), total).map((shard) => shard.reduce((n, g) => n + g.length, 0));
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(2);
    }
  });

  test("neighbouring stories go to different shards", () => {
    const single = Array.from({ length: 12 }, (_, i) => [`Story${i.toString().padStart(2, "0")}.png`]);
    expect(split(single, 4).map((shard) => shard.map((g) => g[0]))).toEqual([
      ["Story00.png", "Story04.png", "Story08.png"],
      ["Story01.png", "Story05.png", "Story09.png"],
      ["Story02.png", "Story06.png", "Story10.png"],
      ["Story03.png", "Story07.png", "Story11.png"],
    ]);
  });

  test("more shards than captures leaves the extra shards empty", () => {
    expect(split([["A.png"], ["B.png"]], 4)).toEqual([[["A.png"]], [["B.png"]], [], []]);
  });
});

describe("planHash", () => {
  test("depends on the selected captures and their baselines' bytes, not on their order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "storybun-plan-"));
    try {
      const a = join(dir, "A.png");
      const b = join(dir, "B.png");
      await Bun.write(a, "one");
      await Bun.write(b, "two");
      const plan = await planHash([a, b]);
      expect(await planHash([b, a])).toBe(plan);
      expect(await planHash([a])).not.toBe(plan);
      // Same captures, another baseline image.
      await Bun.write(b, "three");
      expect(await planHash([a, b])).not.toBe(plan);
      // Same captures, a baseline missing.
      await rm(b);
      expect(await planHash([a, b])).not.toBe(plan);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
