import { canvaskitWasmAdapter } from "./canvaskit-wasm.ts";
import { napiRsCanvasAdapter } from "./napi-rs-canvas.ts";
import { nodeCanvasAdapter } from "./node-canvas.ts";
import { pureimageAdapter } from "./pureimage.ts";
import { satoriAdapter, satoriWasmAdapter } from "./satori.ts";
import { skiaCanvasAdapter } from "./skia-canvas.ts";
import { takumiAdapter, takumiWasmAdapter } from "./takumi.ts";
import type { Adapter } from "./types.ts";

export const adapters: Adapter[] = [
	napiRsCanvasAdapter,
	skiaCanvasAdapter,
	nodeCanvasAdapter,
	canvaskitWasmAdapter,
	pureimageAdapter,
	takumiAdapter,
	takumiWasmAdapter,
	satoriAdapter,
	satoriWasmAdapter,
];
