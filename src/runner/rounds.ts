/**
 * Runs bench.ts for several arms in interleaved rounds and records every
 * round. Usage:
 *   node src/runner/rounds.ts --out rounds.json [--rounds 3] [--quick]
 *     [--adapters a,b] [--scenarios x,y]
 *     --arm <dir>[=<runtime command>] --arm <dir>[=<runtime command>] ...
 *
 * An arm is a checkout plus the runtime that runs it; the command defaults to
 * the runtime running this script. Two checkouts, each under the runtime it
 * pins, is an A/B of two commits; one checkout under several runtimes is a
 * runtime comparison:
 *   --arm /tmp/base=/opt/node24.23/bin/node --arm .=/opt/node24.24/bin/node
 *   --arm .=/opt/node26/bin/node --arm ../bun=bun --arm "../deno=deno run -A"
 *
 * Every round runs each arm once, in a fresh process, and the starting arm
 * rotates each round. That is what makes the arms comparable on a shared CI
 * runner: whatever the machine is doing at a given minute (a noisy neighbour,
 * a frequency change) lands on all arms instead of on whichever happened to
 * run then, and one unlucky process (JIT timing, heap layout) is one round of
 * several instead of the whole measurement.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { BenchResultFile, RoundsFile } from "../results.ts";

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		arm: { type: "string", multiple: true, default: [] },
		rounds: { type: "string", default: "3" },
		out: { type: "string" },
		quick: { type: "boolean", default: false },
		adapters: { type: "string" },
		scenarios: { type: "string" },
	},
});

const rounds = Number(values.rounds);
if (!values.out || values.arm.length === 0 || !Number.isInteger(rounds) || rounds < 1) {
	console.error(
		"usage: node src/runner/rounds.ts --out rounds.json [--rounds N] [--quick] --arm <dir>[=<runtime command>] ...",
	);
	process.exit(1);
}

const arms = values.arm.map((spec) => {
	const split = spec.indexOf("=");
	return split === -1
		? { dir: path.resolve(spec), command: [process.execPath] }
		: {
				dir: path.resolve(spec.slice(0, split)),
				command: spec
					.slice(split + 1)
					.trim()
					.split(/\s+/),
			};
});

const benchArgs = [
	...(values.quick ? ["--quick"] : []),
	...(values.adapters ? ["--adapters", values.adapters] : []),
	...(values.scenarios ? ["--scenarios", values.scenarios] : []),
];

const scratch = await mkdtemp(path.join(os.tmpdir(), "bench-rounds-"));
const file: RoundsFile = { schemaVersion: 1, arms, rounds: [] };
try {
	for (let round = 0; round < rounds; round++) {
		const results: BenchResultFile[] = [];
		for (let turn = 0; turn < arms.length; turn++) {
			const index = (round + turn) % arms.length;
			const arm = arms[index]!;
			const [runtime, ...runtimeArgs] = arm.command;
			const resultPath = path.join(scratch, `${round}-${index}.json`);
			console.log(`\n── round ${round + 1}/${rounds} · ${arm.command.join(" ")} · ${arm.dir}`);
			const child = spawn(runtime!, [...runtimeArgs, "src/runner/bench.ts", ...benchArgs, "--out", resultPath], {
				cwd: arm.dir,
				stdio: "inherit",
			});
			const [code] = (await once(child, "close")) as [number | null];
			if (code !== 0) {
				throw new Error(`bench failed (exit ${code}) for ${arm.command.join(" ")} in ${arm.dir}`);
			}
			results[index] = JSON.parse(await readFile(resultPath, "utf8")) as BenchResultFile;
		}
		file.rounds.push(results);
	}
} finally {
	await rm(scratch, { recursive: true, force: true });
}

const outPath = path.resolve(values.out);
await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(file, null, "\t")}\n`);
console.log(`\n${rounds} round(s) × ${arms.length} arm(s) written to ${outPath}`);
