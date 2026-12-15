import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { OutputFormat } from "./formats.ts";
import type { RuntimeInfo } from "./runtime.ts";
import type { AdapterKind } from "./scenarios/types.ts";

/** Per-library cold-start phases, measured in a process that loads no other library. */
export interface SetupTimings {
	importMs: number;
	fontsMs: number;
	/** Decoding/registering source images. */
	assetsMs: number;
	/** First end-to-end png render+encode (lazy initialization, JIT warm-up). */
	firstRenderMs: number;
}

export function coldStartMs(setup: SetupTimings): number {
	return setup.importMs + setup.fontsMs + setup.assetsMs + setup.firstRenderMs;
}

/** Resident memory of a process that loads one library, in bytes. */
export interface MemoryUsage {
	/** Before the library is imported: the runtime and the harness. */
	idleBytes: number;
	/** After import, fonts, images and the first render. */
	loadedBytes: number;
	/** High-water mark once the renders that follow are done. */
	peakBytes: number;
	/** How many renders followed the first. */
	renders: number;
}

/** What installing a library puts on disk: its packages and everything they depend on. */
export interface InstallFootprint {
	bytes: number;
	packages: number;
	/** Whether any of it is a native addon (.node). */
	native: boolean;
	/** Whether any of it is WebAssembly (.wasm). */
	wasm: boolean;
}

/** What one probe process measures (see runner/probe.ts). */
export interface ProbeResult {
	setup: SetupTimings;
	memory: MemoryUsage;
}

/** `kind`, `packages`, `memory` and `install` are absent in results from a checkout that predates them. */
export type LibraryInfo = { version: string; kind?: AdapterKind; packages?: readonly string[] } & (
	| { status: "ok"; setup: SetupTimings; memory?: MemoryUsage; install?: InstallFootprint }
	| { status: "unsupported"; error: string }
);

export interface BenchStats {
	avgNs: number;
	minNs: number;
	maxNs: number;
	p50Ns: number;
	p75Ns: number;
	p99Ns: number;
	samples: number;
}

export interface ComboId {
	adapter: string;
	scenario: string;
	format: OutputFormat;
}

export interface BenchEntry extends ComboId {
	stats: BenchStats;
	/** Size of the rendered output. Absent in results from a checkout that predates it. */
	bytes?: number;
}

export interface UnsupportedEntry extends ComboId {
	reason: string;
}

export interface BenchResultFile {
	schemaVersion: 1;
	runtime: RuntimeInfo;
	platform: { os: string; arch: string; cpu: string };
	timestamp: string;
	quick: boolean;
	libraries: Record<string, LibraryInfo>;
	/** The scenarios that ran. Absent in results from a checkout that predates it. */
	scenarios?: { name: string; description: string; width: number; height: number }[];
	benchmarks: BenchEntry[];
	unsupported: UnsupportedEntry[];
	/** Set on a result merged from several interleaved rounds (see `mergeRounds`). */
	rounds?: number;
}

/** Raw output of rounds.ts: every arm's bench result for every round. */
export interface RoundsFile {
	schemaVersion: 1;
	arms: { dir: string; command: string[] }[];
	/** `rounds[r][a]` is arm `a`'s result in round `r`. */
	rounds: BenchResultFile[][];
}

export interface BaselineComparison {
	adapter: string;
	scenario: string;
	diffRatio: number;
	pass: boolean;
	diffImage?: string;
}

export interface CrossLibComparison {
	scenario: string;
	adapterA: string;
	adapterB: string;
	diffRatio: number;
	diffImage: string;
}

export interface ValidationResultFile {
	schemaVersion: 1;
	runtime: RuntimeInfo;
	timestamp: string;
	threshold: number;
	baselines: BaselineComparison[];
	crossLibrary: CrossLibComparison[];
	missingBaselines: { adapter: string; scenario: string }[];
}

export function comboName(combo: ComboId): string {
	return `${combo.adapter} · ${combo.scenario} · ${combo.format}`;
}

export function formatMs(ns: number): string {
	const ms = ns / 1e6;
	return `${ms >= 100 ? ms.toFixed(0) : ms.toPrecision(3)} ms`;
}

export function formatBytes(bytes: number): string {
	const [value, unit] = bytes >= 1e6 ? [bytes / 1e6, "MB"] : [bytes / 1e3, "kB"];
	return `${value >= 100 ? value.toFixed(0) : value.toPrecision(3)} ${unit}`;
}

export function isMissingFile(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function median(values: number[]): number {
	const sorted = values.toSorted((a, b) => a - b);
	const mid = sorted.length >> 1;
	return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Collapses one arm's rounds into a single result. Quantiles, cold-start
 * phases and memory take the median across rounds, so one disturbed round
 * cannot move them; the mean is pooled over every sample.
 */
export function mergeRounds(rounds: BenchResultFile[]): BenchResultFile {
	const first = rounds[0]!;

	const libraries: Record<string, LibraryInfo> = {};
	for (const [name, info] of Object.entries(first.libraries)) {
		if (info.status !== "ok") {
			libraries[name] = info;
			continue;
		}
		const measured = rounds.flatMap((r) => {
			const other = r.libraries[name];
			return other?.status === "ok" ? [other] : [];
		});
		const setups = measured.map((m) => m.setup);
		const memories = measured.flatMap((m) => m.memory ?? []);
		libraries[name] = {
			...info,
			setup: {
				importMs: median(setups.map((s) => s.importMs)),
				fontsMs: median(setups.map((s) => s.fontsMs)),
				assetsMs: median(setups.map((s) => s.assetsMs)),
				firstRenderMs: median(setups.map((s) => s.firstRenderMs)),
			},
			memory:
				memories.length > 0
					? {
							idleBytes: median(memories.map((m) => m.idleBytes)),
							loadedBytes: median(memories.map((m) => m.loadedBytes)),
							peakBytes: median(memories.map((m) => m.peakBytes)),
							renders: memories[0]!.renders,
						}
					: undefined,
		};
	}

	const benchmarks = first.benchmarks.map((entry): BenchEntry => {
		const name = comboName(entry);
		const stats = rounds.flatMap((r) => r.benchmarks.find((b) => comboName(b) === name)?.stats ?? []);
		const samples = stats.reduce((sum, s) => sum + s.samples, 0);
		return {
			...entry,
			stats: {
				avgNs: stats.reduce((sum, s) => sum + s.avgNs * s.samples, 0) / samples,
				minNs: Math.min(...stats.map((s) => s.minNs)),
				maxNs: Math.max(...stats.map((s) => s.maxNs)),
				p50Ns: median(stats.map((s) => s.p50Ns)),
				p75Ns: median(stats.map((s) => s.p75Ns)),
				p99Ns: median(stats.map((s) => s.p99Ns)),
				samples,
			},
		};
	});

	return { ...first, timestamp: rounds.at(-1)!.timestamp, libraries, benchmarks, rounds: rounds.length };
}

async function jsonFiles(dir: string): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		if (isMissingFile(error)) return [];
		throw error;
	}
	const found: string[] = [];
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) found.push(...(await jsonFiles(full)));
		else if (entry.name.endsWith(".json")) found.push(full);
	}
	return found;
}

/**
 * Every bench and validation result file under `dir` (recursively), classified
 * by shape. A rounds file contributes one merged bench result per arm.
 */
export async function readResultFiles(
	dir: string,
): Promise<{ bench: BenchResultFile[]; validations: ValidationResultFile[] }> {
	const bench: BenchResultFile[] = [];
	const validations: ValidationResultFile[] = [];
	for (const file of await jsonFiles(dir)) {
		const data = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
		if (data.schemaVersion !== 1) continue;
		if (Array.isArray(data.rounds)) {
			const { arms, rounds } = data as unknown as RoundsFile;
			bench.push(...arms.map((_, arm) => mergeRounds(rounds.map((round) => round[arm]!))));
		} else if (Array.isArray(data.benchmarks)) bench.push(data as unknown as BenchResultFile);
		else if (Array.isArray(data.baselines)) validations.push(data as unknown as ValidationResultFile);
	}
	return { bench, validations };
}
