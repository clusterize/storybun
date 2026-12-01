// Splitting one snapshot run over several machines. Every shard scans,
// fingerprints and selects exactly as an unsharded run does, then captures
// only its own share of the selected captures; `snapshot merge` puts the
// shards' reports back together.

/** One shard of a run: `index` of `total`, 1-based. */
export interface Shard {
  index: number;
  total: number;
}

/** `--shard <index>/<total>`, e.g. `2/4`. Throws on anything else. */
export function parseShard(value: string): Shard {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid --shard ${JSON.stringify(value)}. Expected <index>/<total> with 1 <= index <= total, e.g. 2/4.`);
  }
  return { index, total };
}

/**
 * Splits `groups` into `total` shards. A group is a set of captures that must
 * stay together (the modes sharing one page); `size` is how many captures it
 * holds. Every group lands in exactly one shard, and the split depends only on
 * the groups' keys and sizes, never on the order they come in, so every shard
 * of a run computes the same split on its own.
 *
 * Groups are dealt out in key order, each to the shard with the fewest
 * captures so far (the lowest index on a tie). Shards then differ by at most
 * one group's size, and neighbouring stories, which tend to cost alike, are
 * spread over the shards instead of piling up in one.
 */
export function partition<T>(groups: T[], total: number, key: (group: T) => string, size: (group: T) => number): T[][] {
  const keyed = groups.map((group) => ({ group, key: key(group) }));
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const shards: T[][] = Array.from({ length: total }, () => []);
  const load = new Array<number>(total).fill(0);
  for (const { group } of keyed) {
    let target = 0;
    for (let i = 1; i < total; i++) if (load[i]! < load[target]!) target = i;
    shards[target]!.push(group);
    load[target]! += size(group);
  }
  return shards;
}

/**
 * A short hash of the captures a run selected, the same in every shard of
 * one run. Shards that disagree on it worked from different baselines or
 * manifests, so their shares would overlap or leave gaps; merge refuses them.
 */
export function planHash(selected: Iterable<string>): string {
  const hasher = new Bun.CryptoHasher("sha256");
  for (const name of [...selected].sort()) hasher.update(name + "\n");
  return hasher.digest("hex").slice(0, 16);
}
