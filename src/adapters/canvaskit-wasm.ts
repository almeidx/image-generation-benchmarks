import { createRequire } from "node:module";
import path from "node:path";
import type { Canvas2D } from "../scenarios/types.ts";
import { defineCanvasAdapter } from "./canvas.ts";

interface EmulatedContext extends Canvas2D {
	getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
}

interface EmulatedCanvas {
	getContext(kind: "2d"): EmulatedContext;
	loadFont(data: ArrayBuffer | Uint8Array, descriptors: Record<string, string>): void;
	decodeImage(data: ArrayBuffer | Uint8Array): unknown;
	/**
	 * Encodes PNG unless `mime` is image/jpeg; undefined when the build lacks
	 * that encoder. `quality` goes to Skia's encoder as it is, on Skia's 0..100
	 * scale and not toDataURL's 0..1.
	 */
	toDataURL(mime?: string, quality?: number): string | undefined;
}

interface CanvasKitLike {
	MakeCanvas?(width: number, height: number): EmulatedCanvas;
}

export const canvaskitWasmAdapter = defineCanvasAdapter({
	name: "canvaskit-wasm",
	packageName: "canvaskit-wasm",
	formats: ["png", "jpeg", "raw"],

	async import() {
		const require = createRequire(import.meta.url);
		// The package's default build has no JPEG or WebP encoder; `full` has both.
		const init = (await import("canvaskit-wasm/full")).default as unknown as (opts: {
			locateFile: (file: string) => string;
		}) => Promise<CanvasKitLike>;
		const binDir = path.dirname(require.resolve("canvaskit-wasm/full"));
		const CanvasKit = await init({ locateFile: (file) => path.join(binDir, file) });
		if (typeof CanvasKit.MakeCanvas !== "function") {
			throw new Error("CanvasKit build does not include the canvas2d emulation (MakeCanvas)");
		}
		const makeCanvas = CanvasKit.MakeCanvas.bind(CanvasKit);
		// The emulation only exposes font loading and image decoding as canvas
		// methods, but both fill caches shared by every canvas.
		const shared = makeCanvas(1, 1);
		return {
			registerFonts(fonts) {
				for (const font of fonts) {
					shared.loadFont(font.data, { family: font.family, style: "normal", weight: String(font.weight) });
				}
			},
			decodeImage: (png) => shared.decodeImage(png),
			createSurface(width, height, format) {
				const canvas = makeCanvas(width, height);
				const ctx = canvas.getContext("2d");
				const mime = `image/${format}`;
				return (paint, quality) => {
					paint(ctx);
					if (format === "raw") {
						const { data } = ctx.getImageData(0, 0, width, height);
						return Promise.resolve(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
					}
					const dataUrl = canvas.toDataURL(mime, quality);
					if (dataUrl === undefined) return Promise.reject(new Error(`no ${format} encoder in this CanvasKit build`));
					return Promise.resolve(Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
				};
			},
		};
	},
});
