import { join, resolve } from "path";
import { loadConfig } from "../config.ts";
import { loadReportTemplate } from "./report-html.tsx";
import { resolveReportPath, writeHtmlReport, writeJsonReport } from "./report-files.ts";
import { compareEntries, summarize, type ReportEntry, type SnapshotReport } from "./report-model.ts";

/** What makes two entries the same capture. */
function entryId(entry: ReportEntry): string {
  return JSON.stringify([entry.storyKey, entry.mode, entry.viewport]);
}

/**
 * The report of a whole run, from the reports of its shards: the report the
 * run would have written unsharded, except for `generatedAt`. Throws unless
 * the reports are every shard of one run, each exactly once.
 */
export function mergeReports(reports: SnapshotReport[], now = new Date()): SnapshotReport {
  const first = reports[0];
  if (!first) throw new Error("No reports to merge.");

  const total = first.shard?.total;
  const seen = new Set<number>();
  for (const report of reports) {
    if (!report.shard) throw new Error("A report to merge was not written by a sharded run (`storybun snapshot --shard`).");
    const { index } = report.shard;
    if (report.shard.total !== total) {
      throw new Error(`The reports come from runs split differently: ${total} and ${report.shard.total} shards.`);
    }
    if (seen.has(index)) throw new Error(`Shard ${index}/${total} is there twice.`);
    seen.add(index);
    // Shards that selected different captures (from different baselines, a
    // different manifest or another commit) would overlap or leave gaps, and
    // shards that compared against different baselines would describe no
    // single run.
    if (report.shard.plan !== first.shard!.plan) {
      throw new Error(
        `Shard ${index}/${total} started from other captures or baselines than shard ${first.shard!.index}/${total}. ` +
          "Every shard must run on the same commit with the same baselines.",
      );
    }
    for (const field of ["version", "outDir", "commit", "images", "config"] as const) {
      if (JSON.stringify(report[field]) !== JSON.stringify(first[field])) {
        throw new Error(`Shard ${index}/${total} differs from shard ${first.shard!.index}/${total} in \`${field}\`.`);
      }
    }
  }
  const missing = Array.from({ length: total! }, (_, i) => i + 1).filter((i) => !seen.has(i));
  if (missing.length > 0) {
    throw new Error(`Missing the report of shard ${missing.map((i) => `${i}/${total}`).join(", ")}.`);
  }

  const results = reports.flatMap((r) => r.results).sort(compareEntries);
  const ids = new Set<string>();
  for (const entry of results) {
    const id = entryId(entry);
    if (ids.has(id)) throw new Error(`${entry.storyKey} is in more than one shard's report.`);
    ids.add(id);
  }

  const unchanged = reports.reduce((n, r) => n + (r.summary.unchanged ?? 0), 0);
  const exitCode = Math.max(...reports.map((r) => r.summary.exitCode));
  const { shard: _shard, ...rest } = first;
  return {
    ...rest,
    generatedAt: now.toISOString(),
    summary: summarize(results, unchanged, exitCode),
    results,
  };
}

interface MergeOptions {
  /** The shards' `report.json` files. */
  inputs: string[];
  /** `--json [path]`; default `<outDir>/report.json`. */
  json?: string | true;
  /** `--html [path]`; default `<outDir>/report.html`. */
  html?: string | true;
}

/**
 * `storybun snapshot merge`: writes the whole run's `report.json` and
 * `report.html` from the shards' reports and returns the run's exit code.
 */
export async function runMerge(cwd: string, options: MergeOptions): Promise<number> {
  if (options.inputs.length === 0) {
    console.error("Usage: storybun snapshot merge <report.json>... [--json <path>] [--html <path>]");
    return 1;
  }
  const config = await loadConfig(cwd);
  const outDir = join(cwd, config.snapshot.outDir);

  let report: SnapshotReport;
  try {
    const reports: SnapshotReport[] = [];
    for (const input of options.inputs) reports.push((await Bun.file(resolve(cwd, input)).json()) as SnapshotReport);
    report = mergeReports(reports);
  } catch (err) {
    console.error(`storybun snapshot merge: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  const jsonPath = resolveReportPath(options.json ?? true, cwd, outDir, "report.json");
  await writeJsonReport(jsonPath, report);
  console.log(`JSON report: ${jsonPath}`);
  const htmlPath = resolveReportPath(options.html ?? true, cwd, outDir, "report.html");
  const template = config.snapshot.report.component
    ? await loadReportTemplate(cwd, config.snapshot.report.component)
    : undefined;
  await writeHtmlReport(htmlPath, report, outDir, template);
  console.log(`HTML report: ${htmlPath}`);

  const s = report.summary;
  const counts = [
    `${s.passed} passed`,
    `${s.changed} changed`,
    `${s.new} new`,
    `${s.removed} removed`,
    `${s.captureFailed} could not be captured`,
  ];
  if (s.updated) counts.push(`${s.updated} updated`);
  if (s.unchanged) counts.push(`${s.unchanged} unchanged since their baseline, not captured`);
  console.log(`Merged ${options.inputs.length} shard report(s): ${counts.join(", ")} (exit code ${s.exitCode})`);
  return s.exitCode;
}
