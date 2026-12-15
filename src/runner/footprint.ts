import { execFile } from "node:child_process";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { repoRoot } from "../layout.ts";
import { isMissingFile, type InstallFootprint, type ProbeResult } from "../results.ts";
import { detectRuntime } from "../runtime.ts";

const execFileAsync = promisify(execFile);

/** Runs probe.ts for one library in a fresh process of the runtime running this one. */
export async function probe(adapter: string, scenario: string): Promise<ProbeResult> {
	const runtimeArgs = detectRuntime().name === "deno" ? ["run", "-A"] : [];
	const { stdout } = await execFileAsync(
		process.execPath,
		[...runtimeArgs, "src/runner/probe.ts", "--adapter", adapter, "--scenario", scenario],
		{ cwd: repoRoot },
	);
	return JSON.parse(stdout.trimEnd().split("\n").at(-1)!) as ProbeResult;
}

/** Where `name` resolves from `from`, by Node's lookup: the nearest enclosing node_modules that has it. */
async function locatePackage(name: string, from: string): Promise<string | undefined> {
	for (let dir = from; ; dir = path.dirname(dir)) {
		try {
			return await realpath(path.join(dir, "node_modules", name, "package.json")).then(path.dirname);
		} catch (error) {
			if (!isMissingFile(error)) throw error;
		}
		if (dir === path.dirname(dir)) return undefined;
	}
}

/** Adds up the files of one package. A nested node_modules holds other packages, which are counted as their own. */
async function measurePackage(dir: string, into: InstallFootprint): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules") await measurePackage(file, into);
		} else if (entry.isFile()) {
			into.bytes += (await lstat(file)).size;
			into.native ||= entry.name.endsWith(".node");
			into.wasm ||= entry.name.endsWith(".wasm");
		}
	}
}

/**
 * Measures what `packages` and everything they depend on occupy in this
 * checkout's node_modules: the install for this platform, as the package
 * manager in use laid it out. An optional dependency for another platform is
 * not installed and so not counted.
 */
export async function installFootprint(packages: readonly string[]): Promise<InstallFootprint> {
	const footprint: InstallFootprint = { bytes: 0, packages: 0, native: false, wasm: false };
	const seen = new Set<string>();
	const pending = packages.map((name) => ({ name, from: repoRoot }));
	for (let next = pending.pop(); next; next = pending.pop()) {
		const dir = await locatePackage(next.name, next.from);
		if (!dir || seen.has(dir)) continue;
		seen.add(dir);
		footprint.packages++;
		await measurePackage(dir, footprint);
		const manifest = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as {
			dependencies?: Record<string, string>;
			optionalDependencies?: Record<string, string>;
		};
		for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
			pending.push({ name, from: dir });
		}
	}
	return footprint;
}
