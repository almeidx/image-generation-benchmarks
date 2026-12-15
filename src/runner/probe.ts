/**
 * Measures one library in a process of its own. Usage:
 *   node src/runner/probe.ts --adapter <name> --scenario <name>
 *
 * bench.ts runs this once per library and reads the ProbeResult printed as the
 * last line of stdout. A process that loads only this library is the only
 * place its cold start and its memory can be read: in bench.ts every library
 * shares one process, so a later library finds the modules it has in common
 * with an earlier one already loaded, and resident memory is everyone's.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { adapters } from "../adapters/index.ts";
import { isMissingFile, type ProbeResult } from "../results.ts";
import { scenarios } from "../scenarios/index.ts";
import { loadAssets } from "./load-assets.ts";
import { implementing, renderOptions } from "./prepare.ts";

/** Renders after the first one, enough for memory to reach the level a serving process holds. */
const RENDERS = 25;

async function timed<T>(run: () => T | Promise<T>): Promise<[T, number]> {
	const t0 = performance.now();
	const value = await run();
	return [value, performance.now() - t0];
}

/** High-water mark of this process's resident memory, in bytes. */
function peakRssBytes(): number {
	let status: string;
	try {
		// Linux starts ru_maxrss at the high-water mark of the process that spawned
		// this one, so it would report bench.ts's memory. VmHWM counts from exec.
		status = readFileSync("/proc/self/status", "utf8");
	} catch (error) {
		if (!isMissingFile(error)) throw error;
		return process.resourceUsage().maxRSS * 1024;
	}
	return Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)![1]) * 1024;
}

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { adapter: { type: "string" }, scenario: { type: "string" } },
});
const adapter = adapters.find((a) => a.name === values.adapter);
const scenario = scenarios.find((s) => s.name === values.scenario);
if (!adapter || !scenario || !implementing(adapter.kind)(scenario)) {
	console.error("usage: node src/runner/probe.ts --adapter <name> --scenario <a scenario the adapter renders>");
	process.exit(1);
}

const assets = await loadAssets();
const idleBytes = process.memoryUsage().rss;

const [library, importMs] = await timed(() => adapter.import());
const [withFonts, fontsMs] = await timed(() => library.registerFonts(assets.fonts));
const [renderer, assetsMs] = await timed(() => withFonts.loadImages(assets.images));
const [, firstRenderMs] = await timed(() => renderer.render(scenario, "png", renderOptions));
const loadedBytes = process.memoryUsage().rss;

for (let i = 0; i < RENDERS; i++) await renderer.render(scenario, "png", renderOptions);

const result: ProbeResult = {
	setup: { importMs, fontsMs, assetsMs, firstRenderMs },
	memory: { idleBytes, loadedBytes, peakBytes: peakRssBytes(), renders: RENDERS },
};
console.log(JSON.stringify(result));
