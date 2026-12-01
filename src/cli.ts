#!/usr/bin/env bun

import { loadConfig } from "./config.ts";
import { scanStories } from "./scanner.ts";
import { buildAll } from "./builder.ts";
import { startServer, updateServer } from "./server.ts";
import { watchFiles } from "./watcher.ts";
import { flagValue, parseOptionalPathFlag } from "./cli-args.ts";
import { parseShard, type Shard } from "./snapshot/shard.ts";

const cwd = process.cwd();

async function dev() {
  const config = await loadConfig(cwd);
  console.log("Scanning stories...");

  let { stories, packages } = await scanStories(config, cwd);
  console.log(`Found ${stories.length} story file(s) in ${packages.size} package(s)`);

  console.log("Building...");
  let buildResult = await buildAll(stories, packages, config, cwd);

  const server = startServer(buildResult, config.port);
  console.log(`\nstorybun dev server running at http://localhost:${config.port}\n`);

  // Watch for changes
  let rebuilding = false;
  let pendingRebuild = false;

  async function rebuild() {
    rebuilding = true;
    try {
      ({ stories, packages } = await scanStories(config, cwd));
      buildResult = await buildAll(stories, packages, config, cwd);
      updateServer(server, buildResult);
      console.log(`Rebuilt (${stories.length} story files, ${packages.size} packages)`);
    } catch (err) {
      console.error("Rebuild failed:", err);
    } finally {
      rebuilding = false;
      if (pendingRebuild) {
        pendingRebuild = false;
        rebuild();
      }
    }
  }

  watchFiles(cwd, () => {
    if (rebuilding) {
      pendingRebuild = true;
      return;
    }
    rebuild();
  }, config.ignore);
}

function parseViewport(
  value: string | undefined,
): { width: number; height: number } | undefined {
  if (!value) return undefined;
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) {
    console.error(
      `Invalid --viewport ${JSON.stringify(value)}. Expected WIDTHxHEIGHT, e.g. 1280x720.`,
    );
    process.exit(1);
  }
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseReportImages(value: string | undefined): "all" | "review" | undefined {
  if (value === undefined || value === "all" || value === "review") return value;
  console.error(`Invalid --report-images ${JSON.stringify(value)}. Expected "all" or "review".`);
  process.exit(1);
}

async function snapshot(args: string[]) {
  if (args[0] === "merge") return snapshotMerge(args.slice(1));
  const { runSnapshots } = await import("./snapshot/index.ts");

  const update = args.includes("--update") || args.includes("-u");
  const all = args.includes("--all");
  const codeowners = args.includes("--codeowners");
  const filter = flagValue(args, "--filter");

  const json = parseOptionalPathFlag(args, "--json");
  const html = parseOptionalPathFlag(args, "--html");
  const quiet = args.includes("--quiet") || args.includes("-q");
  // A bare flag (no value) is a typo for one of the two values, not a default.
  const reportImages = parseReportImages(
    args.includes("--report-images") ? (flagValue(args, "--report-images") ?? "") : undefined,
  );

  const shardValue = args.includes("--shard") ? (flagValue(args, "--shard") ?? "") : undefined;
  let shard: Shard | undefined;
  if (shardValue !== undefined) {
    try {
      shard = parseShard(shardValue);
    } catch (err) {
      console.error((err as Error).message);
      process.exit(1);
    }
  }

  const exitCode = await runSnapshots(cwd, { update, all, filter, codeowners, json, html, quiet, reportImages, shard });
  process.exit(exitCode);
}

async function snapshotMerge(args: string[]) {
  const { runMerge } = await import("./snapshot/merge.ts");

  const exitCode = await runMerge(cwd, {
    // `--json <path>` and `--html <path>` take the argument after them.
    inputs: positionals(args, new Set(["--json", "--html"])),
    json: parseOptionalPathFlag(args, "--json"),
    html: parseOptionalPathFlag(args, "--html"),
  });
  process.exit(exitCode);
}

async function list(args: string[]) {
  const { runList } = await import("./list.ts");

  const exitCode = await runList(cwd, {
    json: args.includes("--json"),
    filter: flagValue(args, "--filter"),
  });
  process.exit(exitCode);
}

/** Flags that consume the following argument, so it is not a positional. */
const VALUE_FLAGS = new Set(["--out", "-o", "--viewport", "--mode", "--filter", "--limit"]);

function positionals(args: string[], valueFlags: ReadonlySet<string> = VALUE_FLAGS): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (valueFlags.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    out.push(arg);
  }
  return out;
}

async function components(args: string[]) {
  const { runComponents } = await import("./components-cli.ts");

  const limit = flagValue(args, "--limit");
  const exitCode = await runComponents(cwd, {
    query: positionals(args).join(" ") || undefined,
    json: args.includes("--json"),
    full: args.includes("--full"),
    limit: limit ? Number(limit) : undefined,
  });
  process.exit(exitCode);
}

async function shot(args: string[]) {
  const { runShot } = await import("./snapshot/shot.ts");

  const story = positionals(args)[0];
  if (!story) {
    console.error(
      "Usage: storybun shot <story-key> [--out file.png] [--viewport 1280x720] [--mode dark]\n\n" +
        "Run `storybun list` to see every story key.",
    );
    process.exit(1);
  }

  const exitCode = await runShot(cwd, {
    story,
    out: flagValue(args, "--out") ?? flagValue(args, "-o"),
    viewport: parseViewport(flagValue(args, "--viewport")),
    mode: flagValue(args, "--mode"),
  });
  process.exit(exitCode);
}

function printHelp() {
  console.log(`storybun — a component explorer built on Bun

Usage:
  storybun                       Start the dev server
  storybun snapshot [options]    Capture and compare the changed stories against their baselines
  storybun snapshot merge <report.json>...
                                 Combine the reports of a sharded run into one
  storybun list [options]        Print every story key
  storybun shot <story> [opts]   Write a PNG of one story, leaving baselines untouched
  storybun components [query]    Index of the components stories demonstrate, or search them

snapshot options:
  -u, --update       Accept the current render as the new baseline
      --all          Also capture stories unchanged since their baseline
      --filter <s>   Only stories whose key contains <s>
      --codeowners   Rewrite the CODEOWNERS entry for the snapshot directory
      --json [path]  Write a machine-readable report (default: <outDir>/report.json)
      --html [path]  Write a browsable HTML report (default: <outDir>/report.html)
      --report-images <all|review>
                     review: the reports expect only the images of changed, new
                     and removed captures to be published (default: all)
      --shard <i>/<n>
                     Capture only shard i of n of the selected captures, for a
                     run split over n machines; combine with \`snapshot merge\`
  -q, --quiet        No per-capture progress lines; phases, failures and the summary only

snapshot merge options:
      --json <path>  Where to write the merged report.json (default: <outDir>/report.json)
      --html <path>  Where to write the merged report.html (default: <outDir>/report.html)

list options:
      --json         Emit JSON objects instead of bare keys
      --filter <s>   Only stories whose key contains <s>

shot options:
  -o, --out <path>       Output file (default: <story-key>[-<mode>].png in the cwd)
      --viewport <WxH>   Viewport size (default: the first configured snapshot viewport)
      --mode <name>      Snapshot mode to capture in (default: the first configured mode)

components options:
      --limit <n>        Matches shown in full when searching (default: 5)
      --full             Every component (or every match) in full, not the index
      --json             Emit the same selection as JSON
`);
}

async function main() {
  const command = process.argv[2];
  const args = process.argv.slice(3);

  if (command === "--help" || command === "-h" || command === "help") {
    printHelp();
    return;
  }

  if (command === "snapshot") {
    await snapshot(args);
  } else if (command === "list") {
    await list(args);
  } else if (command === "shot") {
    await shot(args);
  } else if (command === "components") {
    await components(args);
  } else {
    await dev();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
