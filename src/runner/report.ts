/**
 * Aggregates per-runtime result JSONs into RESULTS.md and site data. Usage:
 *   node src/runner/report.ts [--results dir] [--out RESULTS.md]
 *
 * Reads every bench result (<runtime>.json, or a rounds.json from rounds.ts,
 * merged per runtime) and validation file (validation-<runtime>.json) in the
 * results directory.
 *
 * Columns are only comparable when every runtime was measured on the same
 * machine — in CI, one job runs them all in interleaved rounds. The report
 * says so when its inputs came from different machines.
 */
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { outputsDir, resultsDir, siteDir } from "../layout.ts";
import { coldStartMs, formatBytes, formatMs, isMissingFile, readResultFiles } from "../results.ts";
import { runtimeId, runtimeLabel, type RuntimeInfo } from "../runtime.ts";

const { values: cliArgs } = parseArgs({
	args: process.argv.slice(2),
	options: {
		results: { type: "string" },
		out: { type: "string" },
	},
});
const inputDir = path.resolve(cliArgs.results ?? resultsDir);
const outPath = path.resolve(cliArgs.out ?? path.join(inputDir, "RESULTS.md"));

const { bench: benchFiles, validations: validationFiles } = await readResultFiles(inputDir);
if (benchFiles.length === 0) {
	console.error(`no bench result files found under ${inputDir}`);
	process.exit(1);
}

const fileLabel = (f: { runtime: RuntimeInfo }) => runtimeLabel(f.runtime);
benchFiles.sort((a, b) => fileLabel(a).localeCompare(fileLabel(b)));

const allAdapters = [...new Set(benchFiles.flatMap((f) => Object.keys(f.libraries)))];
const allScenarios = [...new Set(benchFiles.flatMap((f) => f.benchmarks.map((b) => b.scenario)))];
const allFormats = [...new Set(benchFiles.flatMap((f) => f.benchmarks.map((b) => b.format)))];

const opsSec = (ns: number) => (1e9 / ns >= 100 ? (1e9 / ns).toFixed(0) : (1e9 / ns).toPrecision(3));

const lines: string[] = [];
lines.push("# Benchmark results");
lines.push("");
const sha = process.env.GITHUB_SHA?.slice(0, 7);
const cpus = [...new Set(benchFiles.map((f) => f.platform.cpu))];
const roundCounts = [...new Set(benchFiles.map((f) => f.rounds ?? 1))];
lines.push(
	`Generated ${new Date().toISOString()}${sha ? ` · commit \`${sha}\`` : ""} · ${benchFiles[0]!.platform.os} ${benchFiles[0]!.platform.arch} · ${cpus.join(" / ")}`,
);
if (cpus.length > 1) {
	lines.push("");
	lines.push(
		"> ⚠️ These runs were measured on different machines. Compare libraries within one runtime column only — differences between columns include the hardware.",
	);
} else if (roundCounts.length === 1 && roundCounts[0]! > 1) {
	lines.push("");
	lines.push(
		`All runtimes were measured on the same machine in ${roundCounts[0]} interleaved rounds (each runtime once per round, in rotating order), so columns are directly comparable.`,
	);
}
if (benchFiles.some((f) => f.quick)) {
	lines.push("");
	lines.push("> ⚠️ Includes quick-mode runs (reduced sample counts) — treat numbers as indicative only.");
}
lines.push("");

lines.push("## Libraries");
lines.push("");
lines.push(`| Library | Version | ${benchFiles.map(fileLabel).join(" | ")} |`);
lines.push(`| --- | --- | ${benchFiles.map(() => "---").join(" | ")} |`);
for (const adapter of allAdapters) {
	const version = benchFiles.map((f) => f.libraries[adapter]?.version).find(Boolean) ?? "?";
	const cells = benchFiles.map((f) => {
		const info = f.libraries[adapter];
		if (!info) return "—";
		return info.status === "ok" ? "✅" : "❌";
	});
	lines.push(`| ${adapter} | ${version} | ${cells.join(" | ")} |`);
}
lines.push("");

lines.push("## Cold start / setup cost");
lines.push("");
lines.push(
	"Measured in a fresh process per library, separately from the steady-state benchmarks: module import, font registration, image decoding, and the first end-to-end render (lazy initialization + warm-up). Relevant for serverless and edge deployments.",
);
lines.push("");
for (const f of benchFiles) {
	lines.push(`<details><summary>${fileLabel(f)}</summary>`);
	lines.push("");
	lines.push("| Library | import | fonts | images | first render | total |");
	lines.push("| --- | --- | --- | --- | --- | --- |");
	for (const adapter of allAdapters) {
		const info = f.libraries[adapter];
		if (info?.status !== "ok") continue;
		const { setup } = info;
		lines.push(
			`| ${adapter} | ${setup.importMs.toFixed(1)} ms | ${setup.fontsMs.toFixed(1)} ms | ${setup.assetsMs.toFixed(1)} ms | ${setup.firstRenderMs.toFixed(1)} ms | ${coldStartMs(setup).toFixed(1)} ms |`,
		);
	}
	lines.push("");
	lines.push("</details>");
	lines.push("");
}

lines.push("## Memory");
lines.push("");
lines.push(
	"Resident memory of a process that loads one library: after setup and the first render, and the high-water mark after more renders of the same image. Both are what the library added to the idle process (the runtime and the harness, before the library is imported), whose size is in the summary line.",
);
lines.push("");
for (const f of benchFiles) {
	const rows = allAdapters.flatMap((adapter) => {
		const info = f.libraries[adapter];
		return info?.status === "ok" && info.memory ? [{ adapter, memory: info.memory }] : [];
	});
	if (rows.length === 0) continue;
	const idle = Math.max(...rows.map((row) => row.memory.idleBytes));
	lines.push(`<details><summary>${fileLabel(f)} · idle process up to ${formatBytes(idle)}</summary>`);
	lines.push("");
	lines.push(`| Library | after setup | peak over ${rows[0]!.memory.renders} more renders |`);
	lines.push("| --- | --- | --- |");
	for (const { adapter, memory } of rows) {
		lines.push(
			`| ${adapter} | +${formatBytes(memory.loadedBytes - memory.idleBytes)} | +${formatBytes(memory.peakBytes - memory.idleBytes)} |`,
		);
	}
	lines.push("");
	lines.push("</details>");
	lines.push("");
}

// The bytes a library encodes do not depend on the runtime, and what it
// installs depends on the package manager, not the runtime version. Both are
// read from one run, the newest Node, whose rendered files are the gallery.
const referenceRun = benchFiles.findLast((f) => f.runtime.name === "node") ?? benchFiles[0]!;
const installRows = allAdapters.flatMap((adapter) => {
	const info = referenceRun.libraries[adapter];
	return info?.status === "ok" && info.install ? [{ adapter, install: info.install, packages: info.packages }] : [];
});
if (installRows.length > 0) {
	lines.push("## Install footprint");
	lines.push("");
	lines.push(
		`What installing each library puts in node_modules on ${referenceRun.platform.os.split(" ")[0]} ${referenceRun.platform.arch}: its packages and everything they depend on, as the package manager of ${fileLabel(referenceRun)} laid them out. Other package managers install differently (Deno, for one, keeps both the glibc and the musl build of a native addon); the dashboard has each runtime's numbers.`,
	);
	lines.push("");
	lines.push("| Library | npm packages | size | packages installed | contains |");
	lines.push("| --- | --- | --- | --- | --- |");
	for (const { adapter, install, packages } of installRows) {
		const contains = [install.native && "native addon", install.wasm && "WebAssembly"].filter(Boolean);
		lines.push(
			`| ${adapter} | ${(packages ?? []).join(", ")} | ${formatBytes(install.bytes)} | ${install.packages} | ${contains.join(", ") || "JavaScript only"} |`,
		);
	}
	lines.push("");
}

lines.push("## Benchmarks");
lines.push("");
lines.push(
	"Mean time per render+encode (operations/second in parentheses). Lower is better; the fastest library per column is bold. `raw` is the library's unencoded frame, so it times the drawing with no encoder behind it.",
);
lines.push("");
for (const scenario of allScenarios) {
	lines.push(`### ${scenario}`);
	lines.push("");
	for (const format of allFormats) {
		const rows = allAdapters
			.map((adapter) => ({
				adapter,
				cells: benchFiles.map((f) =>
					f.benchmarks.find((b) => b.adapter === adapter && b.scenario === scenario && b.format === format),
				),
			}))
			.filter((r) => r.cells.some(Boolean));
		if (rows.length === 0) continue;
		lines.push(`**${format}**`);
		lines.push("");
		lines.push(`| Library | ${benchFiles.map(fileLabel).join(" | ")} |`);
		lines.push(`| --- | ${benchFiles.map(() => "---").join(" | ")} |`);
		const best = benchFiles.map((_, col) => {
			const values = rows.map((r) => r.cells[col]?.stats.avgNs).filter((v): v is number => v !== undefined);
			return values.length > 0 ? Math.min(...values) : undefined;
		});
		for (const row of rows) {
			const cells = row.cells.map((cell, col) => {
				if (!cell) return "—";
				const text = `${formatMs(cell.stats.avgNs)} (${opsSec(cell.stats.avgNs)}/s)`;
				return cell.stats.avgNs === best[col] ? `**${text}**` : text;
			});
			lines.push(`| ${row.adapter} | ${cells.join(" | ")} |`);
		}
		lines.push("");
	}
}

const sizeFormats = allFormats.filter((format) =>
	referenceRun.benchmarks.some((b) => b.format === format && b.bytes !== undefined),
);
if (sizeFormats.length > 0) {
	lines.push("## Output size");
	lines.push("");
	lines.push(
		`Bytes each library produced for the same picture (${fileLabel(referenceRun)}). Libraries default to different compression effort, and some dither gradients, so a faster encode is often a larger file: read the timings above together with these.`,
	);
	lines.push("");
	for (const scenario of allScenarios) {
		lines.push(`<details><summary>${scenario}</summary>`);
		lines.push("");
		lines.push(`| Library | ${sizeFormats.join(" | ")} |`);
		lines.push(`| --- | ${sizeFormats.map(() => "---").join(" | ")} |`);
		for (const adapter of allAdapters) {
			const cells = sizeFormats.map(
				(format) =>
					referenceRun.benchmarks.find((b) => b.adapter === adapter && b.scenario === scenario && b.format === format)
						?.bytes,
			);
			if (cells.every((bytes) => bytes === undefined)) continue;
			lines.push(
				`| ${adapter} | ${cells.map((bytes) => (bytes === undefined ? "—" : formatBytes(bytes))).join(" | ")} |`,
			);
		}
		lines.push("");
		lines.push("</details>");
		lines.push("");
	}
}

const unsupportedRows: string[] = [];
for (const f of benchFiles) {
	for (const [name, info] of Object.entries(f.libraries)) {
		if (info.status === "unsupported") {
			unsupportedRows.push(`| ${name} | ${fileLabel(f)} | (library failed to load) | ${info.error} |`);
		}
	}
	for (const u of f.unsupported) {
		unsupportedRows.push(`| ${u.adapter} | ${fileLabel(f)} | ${u.scenario} / ${u.format} | ${u.reason} |`);
	}
}
if (unsupportedRows.length > 0) {
	lines.push("## Unsupported combinations");
	lines.push("");
	lines.push("| Library | Runtime | Combination | Reason |");
	lines.push("| --- | --- | --- | --- |");
	lines.push(...new Set(unsupportedRows));
	lines.push("");
}

if (validationFiles.length > 0) {
	lines.push("## Validation");
	lines.push("");
	const failures = validationFiles.flatMap((v) =>
		v.baselines
			.filter((b) => !b.pass)
			.map((b) => `| ${b.adapter} | ${fileLabel(v)} | ${b.scenario} | ${(b.diffRatio * 100).toFixed(2)}% |`),
	);
	if (failures.length === 0) {
		lines.push("✅ All outputs match their committed per-library baselines.");
	} else {
		lines.push("| Library | Runtime | Scenario | Pixels differing |");
		lines.push("| --- | --- | --- | --- |");
		lines.push(...failures);
	}
	lines.push("");
	lines.push("### Cross-library similarity (informational)");
	lines.push("");
	lines.push(
		"Pixel difference between libraries rendering the same scenario, within each paradigm group. Rasterizers legitimately differ (antialiasing, font hinting); large values indicate diverging feature support worth checking in the gallery.",
	);
	lines.push("");
	const v = validationFiles[0]!;
	const scenariosInV = [...new Set(v.crossLibrary.map((c) => c.scenario))];
	for (const scenario of scenariosInV) {
		const pairs = v.crossLibrary.filter((c) => c.scenario === scenario);
		lines.push(`<details><summary>${scenario}</summary>`);
		lines.push("");
		lines.push("| Pair | Pixels differing |");
		lines.push("| --- | --- |");
		for (const p of pairs.toSorted((a, b) => b.diffRatio - a.diffRatio)) {
			lines.push(`| ${p.adapterA} ↔ ${p.adapterB} | ${(p.diffRatio * 100).toFixed(2)}% |`);
		}
		lines.push("");
		lines.push("</details>");
		lines.push("");
	}
}

lines.push("---");
lines.push("");
lines.push(
	"Methodology: see the repository README. Setup (fonts, image decoding) is excluded from steady-state numbers; every library renders identical scenario inputs and encodes with identical quality settings.",
);
lines.push("");

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, lines.join("\n"));
console.log(`report written to ${outPath}`);

await mkdir(siteDir, { recursive: true });
await writeFile(
	path.join(siteDir, "data.json"),
	JSON.stringify(
		{
			generated: new Date().toISOString(),
			commit: process.env.GITHUB_SHA ?? null,
			runs: benchFiles,
			galleryRun: benchFiles.indexOf(referenceRun),
			validations: validationFiles,
		},
		null,
		2,
	),
);
console.log(`site data written to ${path.join(siteDir, "data.json")}`);

// Gallery: the reference run's rendered outputs, where site/public/app.js
// loads them from. Results gathered without their outputs have none.
const galleryRuntime = runtimeId(referenceRun.runtime);
try {
	await cp(path.join(outputsDir(inputDir), galleryRuntime), path.join(siteDir, "gallery", "outputs"), {
		recursive: true,
	});
	console.log(`gallery copied from runtime ${galleryRuntime}`);
} catch (error) {
	if (!isMissingFile(error)) throw error;
}
