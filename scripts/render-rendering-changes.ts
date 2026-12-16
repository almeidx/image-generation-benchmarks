/**
 * Stages a pull request artifact that shows what a `pnpm validate` run found:
 * for every render that no longer matches its baseline, the baseline, the new
 * render and their pixel diff. Usage:
 *   node scripts/render-rendering-changes.ts --out <dir>
 *
 * Writes <dir>/report.md and copies the images it references next to it, so
 * the report still has the old baselines once they are regenerated. Run it
 * after `pnpm validate` and before `pnpm baselines:update`. Writes nothing when
 * every render matched.
 * .github/actions/publish-rendering-changes publishes the directory.
 */
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { baselinePath, outputPath, resultsDir } from "../src/layout.ts";
import { readResultFiles } from "../src/results.ts";
import { runtimeId, runtimeLabel } from "../src/runtime.ts";

/** The most files gh-pr-artifact attaches to one artifact. */
const MAX_IMAGES = 50;

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { out: { type: "string" } },
});
if (!values.out) {
	console.error("usage: node scripts/render-rendering-changes.ts --out <dir>");
	process.exit(1);
}
const outDir = path.resolve(values.out);

const { validations } = await readResultFiles(resultsDir);

/** One render to show: its heading, a line about it, and its images by column title. */
interface Section {
	title: string;
	detail: string;
	images: [column: string, file: string][];
}

const changed = validations
	.flatMap((v) => v.baselines.filter((b) => !b.pass).map((b) => ({ ...b, runtime: v.runtime })))
	.toSorted((a, b) => b.diffRatio - a.diffRatio)
	.map(({ adapter, scenario, diffRatio, diffImage, runtime }): Section => {
		const images: Section["images"] = [
			["Baseline", baselinePath(adapter, scenario)],
			["This pull request", outputPath(runtimeId(runtime), adapter, scenario, "png")],
		];
		// A render of another size than its baseline has no pixel diff.
		if (diffImage) images.push(["Difference", path.join(resultsDir, diffImage)]);
		return {
			title: `${adapter} · ${scenario}`,
			detail: `${diffImage ? `${(diffRatio * 100).toFixed(2)}% of pixels differ` : "The render changed size"} · ${runtimeLabel(runtime)}`,
			images,
		};
	});
const added = validations.flatMap((v) =>
	v.missingBaselines.map(({ adapter, scenario }): Section => ({
		title: `${adapter} · ${scenario}`,
		detail: `New: no baseline yet · ${runtimeLabel(v.runtime)}`,
		images: [["This pull request", outputPath(runtimeId(v.runtime), adapter, scenario, "png")]],
	})),
);

await rm(outDir, { recursive: true, force: true });
if (changed.length === 0 && added.length === 0) {
	console.log("every render matches its baseline: nothing staged");
	process.exit(0);
}
await mkdir(outDir, { recursive: true });

const threshold = `${validations[0]!.threshold * 100}%`;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const lines = [
	[
		changed.length > 0 &&
			`${count(changed.length, "render")} differ${changed.length === 1 ? "s" : ""} from the committed baseline in more than ${threshold} of pixels.`,
		added.length > 0 && `${count(added.length, "render")} ${added.length === 1 ? "has" : "have"} no baseline yet.`,
	]
		.filter(Boolean)
		.join(" "),
	"",
];

let staged = 0;
const notShown: string[] = [];
for (const section of [...changed, ...added]) {
	if (staged + section.images.length > MAX_IMAGES) {
		notShown.push(`- ${section.title}: ${section.detail}`);
		continue;
	}
	const cells: string[] = [];
	for (const [column, file] of section.images) {
		// Attachments are uploaded under their file name, so each needs its own.
		const name = `${String(++staged).padStart(2, "0")}-${section.title.replace(" · ", "-")}-${column.toLowerCase().replaceAll(" ", "-")}.png`;
		await copyFile(file, path.join(outDir, name));
		cells.push(`![${section.title}, ${column.toLowerCase()}](./${name})`);
	}
	lines.push(`## ${section.title}`, "", section.detail, "");
	lines.push(`| ${section.images.map(([column]) => column).join(" | ")} |`);
	lines.push(`| ${section.images.map(() => "---").join(" | ")} |`);
	lines.push(`| ${cells.join(" | ")} |`, "");
}
if (notShown.length > 0) {
	lines.push("## Not shown", "", `An artifact holds ${MAX_IMAGES} images. These changed as well:`, "", ...notShown, "");
}

await writeFile(path.join(outDir, "report.md"), lines.join("\n"));
console.log(`report and ${count(staged, "image")} staged in ${outDir}`);
