/**
 * Benchmark runner. Usage:
 *   node src/runner/bench.ts [--quick] [--adapters a,b] [--scenarios x,y] [--out file]
 *
 * Full mode uses mitata for rigorous steady-state sampling; --quick uses a
 * short time-boxed loop intended for A/B comparisons, where rounds.ts runs it
 * several times per side (both sides must use the same mode).
 */
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { bench, run } from "mitata";
import { benchResultPath, outputPath } from "../layout.ts";
import {
	coldStartMs,
	comboName,
	formatBytes,
	type BenchEntry,
	type BenchResultFile,
	type BenchStats,
	type LibraryInfo,
} from "../results.ts";
import { detectRuntime, runtimeId } from "../runtime.ts";
import { scenarios } from "../scenarios/index.ts";
import { installFootprint, probe } from "./footprint.ts";
import { isEncoded, prepare, type Combo } from "./prepare.ts";

/**
 * Quick mode is time-boxed per benchmark, not count-boxed. A fixed count gave
 * a 0.05 ms benchmark a few milliseconds of measurement in total — over before
 * the JIT had settled, which made the sub-millisecond benchmarks the main
 * source of phantom regressions — while spending minutes on a 3 s one.
 */
const QUICK_WARMUP_MS = 250;
const QUICK_SAMPLE_MS = 300;
const QUICK_MIN_SAMPLES = 3;

/** What a probe renders where the library can: the flagship workload, for a cold start and a memory worth quoting. */
const PROBE_SCENARIO = "og-card";

async function quickStats(combo: Combo): Promise<BenchStats> {
	const warmupEnd = performance.now() + QUICK_WARMUP_MS;
	do {
		await combo.render();
	} while (performance.now() < warmupEnd);
	const samplesNs: number[] = [];
	const sampleEnd = performance.now() + QUICK_SAMPLE_MS;
	do {
		const t0 = performance.now();
		await combo.render();
		samplesNs.push((performance.now() - t0) * 1e6);
	} while (samplesNs.length < QUICK_MIN_SAMPLES || performance.now() < sampleEnd);
	samplesNs.sort((a, b) => a - b);
	const at = (q: number) => samplesNs[Math.floor(q * (samplesNs.length - 1))] as number;
	return {
		avgNs: samplesNs.reduce((a, v) => a + v, 0) / samplesNs.length,
		minNs: samplesNs[0] as number,
		maxNs: samplesNs[samplesNs.length - 1] as number,
		p50Ns: at(0.5),
		p75Ns: at(0.75),
		p99Ns: at(0.99),
		samples: samplesNs.length,
	};
}

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		quick: { type: "boolean", default: false },
		adapters: { type: "string" },
		scenarios: { type: "string" },
		out: { type: "string" },
	},
});
const runtime = detectRuntime();
const id = runtimeId(runtime);
console.log(`runtime: ${id}${values.quick ? " (quick mode)" : ""}`);

const prepared = await prepare({ adapters: values.adapters?.split(","), scenarios: values.scenarios?.split(",") });

// Cold start, memory and install size, one library at a time. prepare() has
// already loaded every library once, so each probe process starts cold with
// the files it reads in the page cache, whichever round or library it is.
const libraries: Record<string, LibraryInfo> = {};
for (const { adapter, version, scenario, error } of prepared.libraries) {
	const described = { version, kind: adapter.kind, packages: adapter.packages };
	if (error !== undefined) {
		console.warn(`! ${adapter.name} unsupported on ${id}: ${error}`);
		libraries[adapter.name] = { ...described, status: "unsupported", error };
		continue;
	}
	const rendersFlagship = prepared.combos.some(
		(c) => c.adapter === adapter.name && c.scenario === PROBE_SCENARIO && c.format === "png",
	);
	const { setup, memory } = await probe(adapter.name, rendersFlagship ? PROBE_SCENARIO : scenario.name);
	const install = await installFootprint(adapter.packages);
	libraries[adapter.name] = { ...described, status: "ok", setup, memory, install };
	console.log(
		`${adapter.name}: cold start ${coldStartMs(setup).toFixed(1)} ms, peak memory ${formatBytes(memory.peakBytes)}, install ${formatBytes(install.bytes)} in ${install.packages} package(s)`,
	);
}
for (const entry of prepared.unsupported) {
	console.warn(`! ${comboName(entry)}: ${entry.reason}`);
}

// Preflight outputs feed the report's gallery.
for (const combo of prepared.combos.filter(isEncoded)) {
	const file = outputPath(id, combo.adapter, combo.scenario, combo.format);
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, combo.output);
}
const readyCount = prepared.libraries.filter((library) => library.error === undefined).length;
console.log(`${prepared.combos.length} combinations across ${readyCount} libraries`);

const entries: BenchEntry[] = [];
const entry = (combo: Combo, stats: BenchStats): BenchEntry => ({
	adapter: combo.adapter,
	scenario: combo.scenario,
	format: combo.format,
	stats,
	// A raw frame is width × height × 4 bytes whoever drew it.
	bytes: isEncoded(combo) ? combo.output.length : undefined,
});

if (values.quick) {
	console.log(
		`quick mode: per combination, ≥${QUICK_WARMUP_MS} ms warmup, then ≥${QUICK_SAMPLE_MS} ms and ≥${QUICK_MIN_SAMPLES} samples`,
	);
	for (const combo of prepared.combos) {
		const stats = await quickStats(combo);
		entries.push(entry(combo, stats));
		console.log(`${comboName(combo)}: ${(stats.p50Ns / 1e6).toFixed(2)} ms median over ${stats.samples} samples`);
	}
} else {
	const lookup = new Map<string, Combo>();
	for (const combo of prepared.combos) {
		const name = comboName(combo);
		lookup.set(name, combo);
		bench(name, async () => {
			await combo.render();
		});
	}
	const result = await run();
	for (const b of result.benchmarks) {
		const combo = lookup.get(b.alias);
		const stats = b.runs[0]?.stats;
		if (!combo || !stats) continue;
		entries.push(
			entry(combo, {
				avgNs: stats.avg,
				minNs: stats.min,
				maxNs: stats.max,
				p50Ns: stats.p50,
				p75Ns: stats.p75,
				p99Ns: stats.p99,
				samples: stats.ticks,
			}),
		);
	}
}

const file: BenchResultFile = {
	schemaVersion: 1,
	runtime,
	platform: {
		os: `${os.platform()} ${os.release()}`,
		arch: os.arch(),
		cpu: os.cpus()[0]?.model ?? "unknown",
	},
	timestamp: new Date().toISOString(),
	quick: values.quick,
	libraries,
	scenarios: scenarios
		.filter((scenario) => entries.some((e) => e.scenario === scenario.name))
		.map(({ name, description, width, height }) => ({ name, description, width, height })),
	benchmarks: entries,
	unsupported: prepared.unsupported,
};

const outPath = values.out ?? benchResultPath(id);
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(file, null, "\t")}\n`);
console.log(`results written to ${outPath}`);
