import { FONT_FAMILY } from "../assets.ts";
import { el } from "./helpers.ts";
import type { Scenario } from "./types.ts";

const TAGS = ["flexbox", "text wrapping", "line clamp", "gap", "wrapping rows", "auto margins", "stretch", "padding"];

const STATS: [value: string, label: string][] = [
	["0", "absolute positions"],
	["3", "clamped lines"],
	["8", "wrapping tags"],
];

/**
 * Declarative-only: nothing here has a coordinate. Every other scenario
 * positions its boxes absolutely so both paradigms draw the same picture,
 * which leaves a declarative engine's main job untimed: sizing boxes from
 * their content, breaking text into lines and flowing what follows.
 */
export const flexLayout: Scenario = {
	name: "flex-layout",
	description: "Flexbox-flowed article card: wrapped and clamped text, a wrapping tag row, stretched columns",
	width: 800,
	height: 600,

	declarative(images) {
		return el(
			"div",
			{
				style: {
					width: "100%",
					height: "100%",
					display: "flex",
					flexDirection: "column",
					gap: 20,
					// Satori >=0.46 sizes content-box by default, which would put this
					// padding outside the 800x600 frame.
					boxSizing: "border-box",
					padding: 40,
					backgroundColor: "#f8fafc",
					fontFamily: FONT_FAMILY,
					color: "#0f172a",
				},
			},
			el(
				"div",
				{ style: { display: "flex", alignItems: "center", justifyContent: "space-between" } },
				el(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 16 } },
					el("img", {
						src: images.avatar,
						width: 56,
						height: 56,
						style: { width: 56, height: 56, borderRadius: 9999 },
					}),
					el(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 4 } },
						el("div", { style: { fontSize: 22, fontWeight: 700 } }, "image-generation-benchmarks"),
						el("div", { style: { fontSize: 16, color: "#64748b" } }, "Measured on one runner, in interleaved rounds"),
					),
				),
				el(
					"div",
					{
						style: {
							display: "flex",
							padding: "8px 16px",
							borderRadius: 9999,
							backgroundColor: "#6366f1",
							color: "#f8fafc",
							fontSize: 16,
							fontWeight: 700,
						},
					},
					"LAYOUT",
				),
			),
			el(
				"div",
				{ style: { fontSize: 40, fontWeight: 700, lineHeight: 1.2 } },
				"How an engine lays out a page that nobody positioned by hand",
			),
			el(
				"div",
				{ style: { display: "block", fontSize: 20, lineHeight: 1.5, color: "#475569", lineClamp: 3 } },
				"The header pushes its badge to the far edge, this paragraph wraps to the width it is given and stops " +
					"after three lines, the tags below flow onto as many rows as they need, and the cards at the bottom " +
					"share whatever width is left. Each of those is a decision the engine makes from the content, on " +
					"every render, before it can draw a single pixel.",
			),
			el(
				"div",
				{ style: { display: "flex", flexWrap: "wrap", gap: 12 } },
				...TAGS.map((tag) =>
					el(
						"div",
						{
							style: {
								display: "flex",
								padding: "6px 14px",
								borderRadius: 9999,
								backgroundColor: "#fde68a",
								color: "#3730a3",
								fontSize: 18,
							},
						},
						tag,
					),
				),
			),
			el(
				"div",
				{ style: { display: "flex", gap: 16, marginTop: "auto" } },
				...STATS.map(([value, label]) =>
					el(
						"div",
						{
							style: {
								display: "flex",
								flexDirection: "column",
								flex: 1,
								gap: 4,
								padding: 16,
								borderRadius: 16,
								backgroundColor: "#ffffff",
								boxSizing: "border-box",
								border: "1px solid #e2e8f0",
							},
						},
						el("div", { style: { fontSize: 28, fontWeight: 700 } }, value),
						el("div", { style: { fontSize: 16, color: "#64748b" } }, label),
					),
				),
			),
		);
	},
};
