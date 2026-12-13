/**
 * Compares two bench result files (base vs head) and emits a markdown diff.
 * Usage:
 *   node src/runner/compare.ts base.json head.json [--out file.md]
 *     [--threshold 0.15] [--title text] [--base-label base] [--head-label head]
 *
 * Both files MUST come from the same job on the same runner, in the same mode
 * (--quick): GitHub-hosted runners differ by 1.6x between CPU models, so a
 * time from one job is never comparable with a time from another. The two
 * callers are the PR comment (PR base vs head) and the weekly drift check
 * (pinned reference commit vs main).
 *
 * Because quick-mode numbers are noisy, the delta is computed on the median
 * (p50) and only flagged when it exceeds both a minimum magnitude and the
 * benchmarks' own measured jitter. The number of flagged benchmarks is written
 * to $GITHUB_OUTPUT as `flagged` when running in Actions.
 */
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { comboName, formatMs, isMissingFile, type BenchResultFile, type BenchStats } from "../results.ts";
import { runtimeLabel } from "../runtime.ts";

/** Default minimum relative change worth flagging at all. */
const DEFAULT_THRESHOLD = 0.15;

const { values, positionals } = parseArgs({
	args: process.argv.slice(2),
	allowPositionals: true,
	options: {
		out: { type: "string" },
		threshold: { type: "string" },
		title: { type: "string", default: "Benchmark comparison" },
		"base-label": { type: "string", default: "base" },
		"head-label": { type: "string", default: "head" },
	},
});
const [basePath, headPath] = positionals;
const outPath = values.out;
const baseLabel = values["base-label"];
const headLabel = values["head-label"];
const threshold = values.threshold === undefined ? DEFAULT_THRESHOLD : Number(values.threshold);

if (!headPath) {
	console.error("usage: node src/runner/compare.ts base.json head.json [--out file] [--threshold 0.15]");
	process.exit(1);
}
if (!(threshold > 0)) {
	console.error(`--threshold must be a positive fraction (got ${JSON.stringify(values.threshold)})`);
	process.exit(1);
}

async function load(file: string): Promise<BenchResultFile | undefined> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (err) {
		// A missing file is an expected path — pr-bench.yml runs head-only when the
		// base commit predates the runner. Anything other than "not found" (a
		// corrupt or unreadable file) is a real problem worth surfacing.
		if (!isMissingFile(err)) {
			console.error(`warning: could not read ${file}:`, err);
		}
		return undefined;
	}
	try {
		return JSON.parse(text) as BenchResultFile;
	} catch (err) {
		console.error(`warning: could not parse ${file}:`, err);
		return undefined;
	}
}

const base = basePath ? await load(basePath) : undefined;
const head = await load(headPath);
if (!head) {
	console.error(`cannot read head results: ${headPath}`);
	process.exit(1);
}

const [baseTitle, headTitle] = [baseLabel, headLabel].map((label) => label.charAt(0).toUpperCase() + label.slice(1));
const thresholdPct = `±${+(threshold * 100).toFixed(1)}%`;
let flaggedCount = 0;

const lines: string[] = [];
lines.push(`## 📊 ${values.title}`);
lines.push("");
lines.push(
	`Runtime: ${runtimeLabel(head.runtime)} · ${head.platform.cpu}${head.quick ? " · quick mode (indicative numbers)" : ""}`,
);
lines.push("");

const pctOf = (delta: number) => `${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;

/**
 * Relative upper-quartile spread — a robust, outlier-resistant proxy for a
 * benchmark's run-to-run jitter. Raw samples aren't persisted, so this is
 * derived from the summary quartiles (p75 vs p50) rather than a true stddev.
 */
const relSpread = (s: BenchStats) => (s.p50Ns > 0 ? Math.max(0, (s.p75Ns - s.p50Ns) / s.p50Ns) : 0);

if (!base) {
	lines.push(`_No ${baseLabel} results available (new benchmark setup?) — ${headLabel}-only numbers below._`);
	lines.push("");
	lines.push("| Benchmark | Median |");
	lines.push("| --- | --- |");
	for (const b of head.benchmarks) {
		lines.push(`| ${comboName(b)} | ${formatMs(b.stats.p50Ns)} |`);
	}
	lines.push("");
} else {
	const versionChanges: string[] = [];
	for (const [lib, info] of Object.entries(head.libraries)) {
		const baseInfo = base.libraries[lib];
		if (baseInfo && baseInfo.version !== info.version) {
			versionChanges.push(`- **${lib}**: \`${baseInfo.version}\` → \`${info.version}\``);
		}
	}
	if (versionChanges.length > 0) {
		lines.push("**Library version changes:**");
		lines.push(...versionChanges);
		lines.push("");
	}

	const baseMap = new Map(base.benchmarks.map((b) => [comboName(b), b]));
	const headMap = new Map(head.benchmarks.map((b) => [comboName(b), b]));

	interface Row {
		name: string;
		baseNs: number;
		headNs: number;
		delta: number;
		/** Combined measured jitter of both sides; deltas within it are noise. */
		noiseBand: number;
	}
	const rows: Row[] = [];
	for (const b of head.benchmarks) {
		const baseRow = baseMap.get(comboName(b));
		// Skip degenerate medians — a non-positive denominator makes the ratio
		// non-finite and poisons formatting/sorting/filtering downstream.
		if (!baseRow || baseRow.stats.p50Ns <= 0) continue;
		rows.push({
			name: comboName(b),
			baseNs: baseRow.stats.p50Ns,
			headNs: b.stats.p50Ns,
			delta: (b.stats.p50Ns - baseRow.stats.p50Ns) / baseRow.stats.p50Ns,
			noiseBand: relSpread(baseRow.stats) + relSpread(b.stats),
		});
	}

	// A change is "interesting" only when it clears both a minimum magnitude and
	// the benchmarks' own quick-mode noise — a real regression shifts the whole
	// distribution and clears this; run-to-run jitter does not.
	const flagged = rows
		.filter((r) => Math.abs(r.delta) >= Math.max(threshold, r.noiseBand))
		.toSorted((a, b) => a.delta - b.delta);
	flaggedCount = flagged.length;
	const added = head.benchmarks.filter((b) => !baseMap.has(comboName(b)));
	const removed = base.benchmarks.filter((b) => !headMap.has(comboName(b)));

	lines.push(`### ${baseTitle} → ${headLabel} (same runner)`);
	lines.push("");
	if (flagged.length === 0) {
		lines.push(`No benchmark moved beyond ${thresholdPct} *and* its own quick-mode noise.`);
		lines.push("");
	} else {
		lines.push(`**Interesting changes** (beyond ${thresholdPct} and the benchmark's own measured noise):`);
		lines.push("");
		lines.push(`| Benchmark | ${baseTitle} | ${headTitle} | Δ (median) |`);
		lines.push("| --- | --- | --- | --- |");
		for (const r of flagged) {
			const icon = r.delta < 0 ? "🚀" : "⚠️";
			lines.push(`| ${r.name} | ${formatMs(r.baseNs)} | ${formatMs(r.headNs)} | ${icon} ${pctOf(r.delta)} |`);
		}
		lines.push("");
	}

	if (added.length > 0) {
		lines.push(`**Newly supported:** ${added.map(comboName).join(", ")}`);
		lines.push("");
	}
	if (removed.length > 0) {
		lines.push(`**No longer supported:** ${removed.map(comboName).join(", ")}`);
		lines.push("");
	}

	lines.push("<details><summary>All results (median)</summary>");
	lines.push("");
	lines.push(`| Benchmark | ${baseTitle} | ${headTitle} | Δ |`);
	lines.push("| --- | --- | --- | --- |");
	for (const r of rows.toSorted((a, b) => a.name.localeCompare(b.name))) {
		lines.push(`| ${r.name} | ${formatMs(r.baseNs)} | ${formatMs(r.headNs)} | ${pctOf(r.delta)} |`);
	}
	lines.push("");
	lines.push("</details>");
	lines.push("");
}

if (process.env.GITHUB_OUTPUT) {
	await appendFile(process.env.GITHUB_OUTPUT, `flagged=${flaggedCount}\n`);
}

const output = lines.join("\n");
if (outPath) {
	await writeFile(outPath, output);
	console.error(`comparison written to ${outPath}`);
} else {
	console.log(output);
}
