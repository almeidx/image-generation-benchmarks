/**
 * Compares the two arms of a rounds file (base first, head second) and emits a
 * markdown diff. Usage:
 *   node src/runner/rounds.ts --quick --rounds 5 --out rounds.json --arm <base dir> --arm <head dir>
 *   node src/runner/compare.ts rounds.json [--out file.md]
 *     [--threshold 0.15] [--title text] [--base-label base] [--head-label head]
 *
 * Both arms were measured in the same job on the same runner, in interleaved
 * rounds, each under the runtime its own checkout pins (a runtime bump is part
 * of the change) — never against numbers stored from another run: GitHub-hosted
 * runners differ by 1.6x between CPU models, so a time from one job says
 * nothing about a time from another. The two callers are the PR comment (PR
 * base vs head) and the weekly drift check (pinned reference commit vs main).
 *
 * Each round yields one head/base ratio per benchmark, from two processes that
 * ran minutes apart at most. The reported change is the median of those ratios,
 * and their range is the measured noise: a benchmark is flagged only when the
 * median clears the threshold AND every round moved in the same direction. A
 * real change shifts every round; a noisy neighbour or one unlucky process
 * does not. When running in Actions, the number of flagged benchmarks is
 * written to $GITHUB_OUTPUT as `flagged`, and how many of them got slower as
 * `regressions`.
 */
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { comboName, formatMs, median, mergeRounds, type RoundsFile } from "../results.ts";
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
const [roundsPath] = positionals;
const baseLabel = values["base-label"];
const headLabel = values["head-label"];
const threshold = values.threshold === undefined ? DEFAULT_THRESHOLD : Number(values.threshold);

if (!roundsPath) {
	console.error("usage: node src/runner/compare.ts rounds.json [--out file] [--threshold 0.15]");
	process.exit(1);
}
if (!(threshold > 0)) {
	console.error(`--threshold must be a positive fraction (got ${JSON.stringify(values.threshold)})`);
	process.exit(1);
}

const file = JSON.parse(await readFile(roundsPath, "utf8")) as RoundsFile;
if (file.arms.length !== 2) {
	console.error(`${roundsPath} has ${file.arms.length} arm(s); compare needs exactly two (base, then head)`);
	process.exit(1);
}

const base = mergeRounds(file.rounds.map((round) => round[0]!));
const head = mergeRounds(file.rounds.map((round) => round[1]!));
const baseMap = new Map(base.benchmarks.map((b) => [comboName(b), b]));
const headMap = new Map(head.benchmarks.map((b) => [comboName(b), b]));
/** Per round, per arm: benchmark name → median time. */
const roundMedians = file.rounds.map((round) =>
	round.map((arm) => new Map(arm.benchmarks.map((b) => [comboName(b), b.stats.p50Ns]))),
);

interface Row {
	name: string;
	baseNs: number;
	headNs: number;
	/** Median of the per-round head/base ratios, minus one. */
	delta: number;
	/** Smallest and largest per-round change: the noise measured in this job. */
	low: number;
	high: number;
}
const rows: Row[] = [];
for (const b of head.benchmarks) {
	const name = comboName(b);
	const baseRow = baseMap.get(name);
	if (!baseRow) continue;
	// A round only counts when both sides produced a usable median: a
	// non-positive denominator would make the ratio non-finite.
	const ratios = roundMedians.flatMap(([baseRound, headRound]) => {
		const baseNs = baseRound!.get(name);
		const headNs = headRound!.get(name);
		return baseNs !== undefined && headNs !== undefined && baseNs > 0 ? [headNs / baseNs] : [];
	});
	if (ratios.length === 0) continue;
	rows.push({
		name,
		baseNs: baseRow.stats.p50Ns,
		headNs: b.stats.p50Ns,
		delta: median(ratios) - 1,
		low: Math.min(...ratios) - 1,
		high: Math.max(...ratios) - 1,
	});
}

const flagged = rows
	.filter((r) => Math.abs(r.delta) >= threshold && (r.low > 0 || r.high < 0))
	.toSorted((a, b) => a.delta - b.delta);
const added = head.benchmarks.filter((b) => !baseMap.has(comboName(b)));
const removed = base.benchmarks.filter((b) => !headMap.has(comboName(b)));

const pctOf = (delta: number) => `${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;
const [baseTitle, headTitle] = [baseLabel, headLabel].map((label) => label.charAt(0).toUpperCase() + label.slice(1));
const thresholdPct = `±${+(threshold * 100).toFixed(1)}%`;
const roundCount = file.rounds.length;
const baseRuntime = runtimeLabel(base.runtime);
const headRuntime = runtimeLabel(head.runtime);

const lines: string[] = [];
lines.push(`## 📊 ${values.title}`);
lines.push("");
lines.push(
	`Runtime: ${baseRuntime === headRuntime ? headRuntime : `**${baseRuntime} → ${headRuntime}**`} · ${head.platform.cpu}${head.quick ? " · quick mode" : ""} · ${baseLabel} and ${headLabel} measured on this one runner in ${roundCount} interleaved round${roundCount === 1 ? "" : "s"}`,
);
lines.push("");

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

if (flagged.length === 0) {
	lines.push(`No benchmark moved beyond ${thresholdPct} in every round.`);
	lines.push("");
} else {
	lines.push(`**Changes beyond ${thresholdPct}** that every round agrees on:`);
	lines.push("");
	lines.push(`| Benchmark | ${baseTitle} | ${headTitle} | Δ (median of rounds) | Range across rounds |`);
	lines.push("| --- | --- | --- | --- | --- |");
	for (const r of flagged) {
		const icon = r.delta < 0 ? "🚀" : "⚠️";
		lines.push(
			`| ${r.name} | ${formatMs(r.baseNs)} | ${formatMs(r.headNs)} | ${icon} ${pctOf(r.delta)} | ${pctOf(r.low)} … ${pctOf(r.high)} |`,
		);
	}
	lines.push("");
}
if (rows.length > 0) {
	lines.push(
		`Noise on this runner: for half of the benchmarks the rounds stayed within ${(median(rows.map((r) => r.high - r.low)) * 100).toFixed(1)} percentage points of each other.`,
	);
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
lines.push(`| Benchmark | ${baseTitle} | ${headTitle} | Δ | Range across rounds |`);
lines.push("| --- | --- | --- | --- | --- |");
for (const r of rows.toSorted((a, b) => a.name.localeCompare(b.name))) {
	lines.push(
		`| ${r.name} | ${formatMs(r.baseNs)} | ${formatMs(r.headNs)} | ${pctOf(r.delta)} | ${pctOf(r.low)} … ${pctOf(r.high)} |`,
	);
}
lines.push("");
lines.push("</details>");
lines.push("");

if (process.env.GITHUB_OUTPUT) {
	const regressions = flagged.filter((r) => r.delta > 0).length;
	await appendFile(process.env.GITHUB_OUTPUT, `flagged=${flagged.length}\nregressions=${regressions}\n`);
}

const output = lines.join("\n");
if (values.out) {
	await writeFile(values.out, output);
	console.error(`comparison written to ${values.out}`);
} else {
	console.log(output);
}
