import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { buildImages } from "../assets.ts";
import type { Adapter } from "./types.ts";

/** Rasterizes one satori SVG at `width` pixels wide, to a PNG or to raw pixels. */
type Rasterize = (svg: string, width: number, format: "png" | "raw") => Uint8Array;

/**
 * Satori only produces SVG, so a raster format is satori plus an SVG
 * rasterizer. Each rasterizer is its own adapter: which one a deployment can
 * load decides what it measures.
 */
function defineSatoriAdapter<F extends "png" | "svg" | "raw">(spec: {
	name: string;
	formats: readonly F[];
	/** npm package of the rasterizer. */
	rasterizer: string;
	importRasterizer(): Promise<Rasterize>;
}): Adapter<"declarative", F> {
	return {
		name: spec.name,
		kind: "declarative",
		packages: ["satori", spec.rasterizer],
		formats: spec.formats,

		async import() {
			const satori = (await import("satori")).default;
			const rasterize = await spec.importRasterizer();
			return {
				registerFonts(registered) {
					const fonts = registered.map((font) => ({
						name: font.family,
						data: Buffer.from(font.data),
						weight: font.weight,
						style: "normal" as const,
					}));
					return {
						async loadImages(pngs) {
							const srcs = await buildImages(
								(name) => `data:image/png;base64,${Buffer.from(pngs[name]).toString("base64")}`,
							);
							return {
								async render(scenario, format) {
									const svg = await satori(scenario.declarative(srcs) as never, {
										width: scenario.width,
										height: scenario.height,
										fonts,
									});
									if (format === "svg") return new TextEncoder().encode(svg);
									// Satori outputs text as paths, so rasterization needs no font config.
									return rasterize(svg, scenario.width, format);
								},
							};
						},
					};
				},
			};
		},
	};
}

/** Satori with resvg as a native addon. */
export const satoriAdapter = defineSatoriAdapter({
	name: "satori",
	formats: ["png", "svg", "raw"],
	rasterizer: "@resvg/resvg-js",
	async importRasterizer() {
		const { Resvg } = await import("@resvg/resvg-js");
		return (svg, width, format) => {
			const image = new Resvg(svg, { fitTo: { mode: "width", value: width } }).render();
			return format === "raw" ? image.pixels : image.asPng();
		};
	},
});

/**
 * Satori with resvg compiled to WebAssembly: the pairing that runs where a
 * native addon cannot load (edge runtimes). Its SVG would be the `satori`
 * adapter's SVG, so only the rasterized formats are listed.
 */
export const satoriWasmAdapter = defineSatoriAdapter({
	name: "satori-wasm",
	formats: ["png", "raw"],
	rasterizer: "@resvg/resvg-wasm",
	async importRasterizer() {
		const { initWasm, Resvg } = await import("@resvg/resvg-wasm");
		const require = createRequire(import.meta.url);
		await initWasm(await readFile(require.resolve("@resvg/resvg-wasm/index_bg.wasm")));
		return (svg, width, format) => {
			const resvg = new Resvg(svg, { fitTo: { mode: "width", value: width } });
			const image = resvg.render();
			const bytes = format === "raw" ? image.pixels : image.asPng();
			// Both live in the module's linear memory, which only grows: left to the
			// garbage collector, a render loop outruns it.
			image.free();
			resvg.free();
			return bytes;
		};
	},
});
