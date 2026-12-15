import { buildImages, IMAGE_NAMES } from "../assets.ts";
import type { Adapter } from "./types.ts";

type TakumiFormat = "png" | "jpeg" | "webp" | "svg" | "raw";

interface SourceOptions {
	width: number;
	height: number;
	css: unknown[];
	images: { src: string; data: Uint8Array }[];
}

// Structural: the native and WebAssembly packages each export their own
// Renderer class, the same shape under two unrelated types. Their `render`
// and `renderSvg` are overloaded, so each class is cast to this one.
interface TakumiRenderer {
	registerFont(font: { data: Uint8Array; weight: number }): Promise<unknown>;
	render(
		node: unknown,
		options: SourceOptions & ({ format: "png" | "raw" } | { format: "jpeg" | "webp"; quality: number }),
	): Promise<Uint8Array>;
	renderSvg(node: unknown, options: SourceOptions): Promise<string>;
}
type TakumiRendererClass = new () => TakumiRenderer;

function defineTakumiAdapter<F extends TakumiFormat>(spec: {
	name: string;
	/** npm package of the renderer. */
	packageName: string;
	formats: readonly F[];
	importRenderer(): Promise<TakumiRendererClass>;
}): Adapter<"declarative", F> {
	return {
		name: spec.name,
		kind: "declarative",
		packages: [spec.packageName, "@takumi-rs/helpers"],
		formats: spec.formats,

		async import() {
			const Renderer = await spec.importRenderer();
			const { fromJsx } = await import("@takumi-rs/helpers/jsx");
			const renderer = new Renderer();
			const encoder = new TextEncoder();
			return {
				async registerFonts(fonts) {
					for (const font of fonts) await renderer.registerFont({ data: font.data, weight: font.weight });
					return {
						async loadImages(pngs) {
							const srcs = await buildImages((name) => `bench://${name}`);
							// Takumi takes encoded images with each render and decodes one the
							// first time a render draws it, keeping the pixels for the next.
							const images = IMAGE_NAMES.map((name) => ({ src: srcs[name], data: pngs[name] }));
							return {
								async render(scenario, format, { quality }) {
									// Takumi renders a node tree; turning the element into one is what
									// its `render(<jsx />)` entry point does first, so it is timed.
									const { node, css } = await fromJsx(scenario.declarative(srcs) as never);
									const source = { width: scenario.width, height: scenario.height, css, images };
									if (format === "svg") return encoder.encode(await renderer.renderSvg(node, source));
									if (format === "png" || format === "raw") return renderer.render(node, { ...source, format });
									return renderer.render(node, { ...source, format, quality });
								},
							};
						},
					};
				},
			};
		},
	};
}

/** Takumi as a native addon. */
export const takumiAdapter = defineTakumiAdapter({
	name: "takumi",
	packageName: "@takumi-rs/core",
	formats: ["png", "jpeg", "webp", "svg", "raw"],
	importRenderer: async () => (await import("@takumi-rs/core")).Renderer as unknown as TakumiRendererClass,
});

/**
 * Takumi compiled to WebAssembly, for where a native addon cannot load (edge
 * runtimes, browsers). Its WebP encoder is lossless only and ignores
 * `quality`, so WebP is left out: it could not use the shared encode settings.
 */
export const takumiWasmAdapter = defineTakumiAdapter({
	name: "takumi-wasm",
	packageName: "@takumi-rs/wasm",
	formats: ["png", "jpeg", "svg", "raw"],
	// The `node` entry reads the .wasm file next to it and instantiates it on import.
	importRenderer: async () => (await import("@takumi-rs/wasm/node")).Renderer as unknown as TakumiRendererClass,
});
