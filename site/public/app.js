const REPO_URL = "https://github.com/almeidx/image-generation-benchmarks";
/** Formats with a raster encoder behind them: a render of one is the drawing plus the encoding. */
const RASTER_FORMATS = ["png", "jpeg", "webp", "avif"];
const KIND_LABELS = { canvas: "canvas API", declarative: "JSX and CSS" };
const HEAT_MAX = 45;

const $ = (id) => document.getElementById(id);
const escapeHtml = (text) =>
	String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const sig3 = (value) => (value >= 100 ? value.toFixed(0) : value.toPrecision(3));
const fmtMs = (ms) => `${sig3(ms)} ms`;
const fmtBytes = (bytes) => (bytes >= 1e6 ? `${sig3(bytes / 1e6)} MB` : `${sig3(bytes / 1e3)} kB`);
const fmtRatio = (ratio) => `${sig3(ratio)}×`;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const runtimeLabel = (run) => `${run.runtime.name} ${run.runtime.version}`;
const comboKey = (adapter, scenario, format) => `${adapter}\n${scenario}\n${format}`;
const coldStartMs = (setup) => setup.importMs + setup.fontsMs + setup.assetsMs + setup.firstRenderMs;

let data;
/** Library names, in the order the harness runs them. */
let adapters;
/** Every format some library produced. */
let formats;
/** Per run, its benchmarks by `comboKey`. */
const lookups = new Map();
const state = { runtime: "", scenario: "", format: "", sort: { key: "render", descending: false } };

const currentRun = () => data.runs.find((run) => runtimeLabel(run) === state.runtime);
const entryOf = (run, adapter, scenario, format) => lookups.get(run).get(comboKey(adapter, scenario, format));
const msOf = (run, adapter, scenario, format) => {
	const entry = entryOf(run, adapter, scenario, format);
	return entry && entry.stats.avgNs / 1e6;
};
/** The run whose rendered files the gallery holds. */
const galleryRun = () => data.runs[data.galleryRun];
// A library's description and a scenario's are the same on every runtime: the first run that has one will do.
const libraryInfo = (adapter) => data.runs.map((run) => run.libraries[adapter]).find(Boolean);
const scenarioInfo = (name) => data.runs.flatMap((run) => run.scenarios ?? []).find((s) => s.name === name);

// Charts

function legend(items, shape = "") {
	return `<ul class="legend">${items
		.map(({ series, label }) => `<li><i class="swatch ${shape} ${series}"></i>${escapeHtml(label)}</li>`)
		.join("")}</ul>`;
}

/** Horizontal bars, one row a library, their segments stacked on one linear axis. */
function bars(rows) {
	const max = Math.max(...rows.map((row) => sum(row.segments.map((segment) => segment.value))));
	return `<div class="bars">${rows
		.map(
			(row) => `<div class="chart-row">
		<span title="${escapeHtml(row.title ?? "")}">${escapeHtml(row.label)}</span>
		<span class="bar-track">${row.segments
			.map(
				({ value, series, title }) =>
					`<i class="bar-seg ${series}" style="width:${(value / max) * 100}%" title="${escapeHtml(title)}"></i>`,
			)
			.join("")}</span>
		<span class="bar-value mono">${row.value}</span></div>`,
		)
		.join("")}</div>`;
}

/** A log axis over `values`, with its ends and ticks on 1, 2 and 5 times a power of ten. */
function logScale(values) {
	const [min, max] = [Math.min(...values), Math.max(...values)];
	const steps = [];
	for (let exponent = Math.floor(Math.log10(min)); exponent <= Math.ceil(Math.log10(max)); exponent++) {
		for (const step of [1, 2, 5]) steps.push(Number((step * 10 ** exponent).toPrecision(1)));
	}
	const low = steps.findLast((step) => step <= min);
	const high = steps.find((step) => step >= max && step > low);
	const isPowerOfTen = (tick) => tick.toExponential().startsWith("1");
	let ticks = steps.filter((step) => step >= low && step <= high);
	// Too many to label: keep the powers of ten.
	if (ticks.length > 8) ticks = ticks.filter(isPowerOfTen);
	return {
		ticks,
		position: (value) => (Math.log(value / low) / Math.log(high / low)) * 100,
		/** The class of a tick's label: a narrow axis drops the ones between powers of ten. */
		tickClass: (tick) => (isPowerOfTen(tick) ? "tick" : "tick minor"),
	};
}

const tickMs = (ms) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);
const tickBytes = (bytes) => (bytes >= 1e6 ? `${bytes / 1e6} MB` : `${bytes / 1e3} kB`);

/** One lane a library, a point for each of its measurements, on a shared log axis. */
function dotPlot(rows) {
	const scale = logScale(rows.flatMap((row) => row.points.map((point) => point.value)));
	const grid = scale.ticks.map((tick) => `<i class="gridline" style="left:${scale.position(tick)}%"></i>`).join("");
	return `<div class="dotplot">${rows
		.map(
			(row) => `<div class="chart-row">
		<span>${escapeHtml(row.label)}</span>
		<span class="lane">${grid}${row.points
			.map(
				({ value, series, selected, title }) =>
					`<i class="point ${series}${selected ? " selected" : ""}" style="left:${scale.position(value)}%" title="${escapeHtml(title)}"></i>`,
			)
			.join("")}</span>
		<span class="bar-value mono">${row.value}</span></div>`,
		)
		.join("")}
		<div class="chart-row"><span></span>
		<span class="lane axis mono">${scale.ticks
			.map(
				(tick) => `<span class="${scale.tickClass(tick)}" style="left:${scale.position(tick)}%">${tickMs(tick)}</span>`,
			)
			.join("")}</span>
		<span></span></div></div>`;
}

/** Labelled points on two log axes: file size across, time up. */
function scatter(points) {
	const x = logScale(points.map((point) => point.bytes));
	const y = logScale(points.map((point) => point.ms));
	return `<div class="scatter">
		${x.ticks.map((tick) => `<i class="gridline" style="left:${x.position(tick)}%"></i><span class="${x.tickClass(tick)} x mono" style="left:${x.position(tick)}%">${tickBytes(tick)}</span>`).join("")}
		${y.ticks.map((tick) => `<i class="gridline horizontal" style="bottom:${y.position(tick)}%"></i><span class="tick y mono" style="bottom:${y.position(tick)}%">${tickMs(tick)}</span>`).join("")}
		<span class="axis-title x mono">file size →</span>
		<span class="axis-title y mono">↑ time per render</span>
		${points
			.map(
				({ label, bytes, ms, series }) =>
					`<span class="mark ${series}${x.position(bytes) > 70 ? " flip" : ""}" style="left:${x.position(bytes)}%;bottom:${y.position(ms)}%" title="${escapeHtml(`${label}: ${fmtMs(ms)}, ${fmtBytes(bytes)}`)}"><i></i>${escapeHtml(label)}</span>`,
			)
			.join("")}
	</div>`;
}

/** A table cell shaded by `heat`, from 0 (as good as the best) to 1 (as far from it as the shading goes). */
function heatCell(text, heat, title = "") {
	return heat === 0
		? `<td class="num best" title="${escapeHtml(title)}">${text}</td>`
		: `<td class="num heat" style="--heat:${Math.min(1, heat) * HEAT_MAX}" title="${escapeHtml(title)}">${text}</td>`;
}

const empty = (text) => `<p class="note">${escapeHtml(text)}</p>`;

// Sections

const OVERVIEW_COLUMNS = [
	{ key: "render", format: fmtMs },
	{ key: "draw", label: "draw only", format: fmtMs },
	{ key: "size", label: "file size", format: fmtBytes },
	{ key: "cold", label: "cold start", format: fmtMs },
	{ key: "memory", label: "peak memory", format: (bytes) => `+${fmtBytes(bytes)}` },
	{ key: "install", label: "install size", format: fmtBytes },
];

function builtWith(install) {
	if (!install) return "";
	return install.native ? "native addon" : install.wasm ? "WebAssembly" : "JavaScript";
}

function renderOverview() {
	const run = currentRun();
	const { scenario, format, sort } = state;
	$("overview-note").innerHTML =
		`Every library on <b>${escapeHtml(state.runtime)}</b>, lower is better in every column and the best is marked. ` +
		`The first three columns follow the scenario and format selected above; click a heading to sort by it.`;

	const rows = adapters.map((adapter) => {
		const info = run.libraries[adapter];
		const ok = info?.status === "ok" ? info : undefined;
		return {
			adapter,
			info,
			values: {
				render: msOf(run, adapter, scenario, format),
				draw: msOf(run, adapter, scenario, "raw"),
				size: entryOf(run, adapter, scenario, format)?.bytes,
				cold: ok && coldStartMs(ok.setup),
				memory: ok?.memory && ok.memory.peakBytes - ok.memory.idleBytes,
				install: ok?.install?.bytes,
			},
		};
	});
	// A library with nothing to show in the sorted column goes last, whichever way it is sorted.
	rows.sort((a, b) => {
		const [left, right] = [a.values[sort.key], b.values[sort.key]];
		if (left === undefined || right === undefined) return (left === undefined) - (right === undefined);
		return sort.descending ? right - left : left - right;
	});

	const range = Object.fromEntries(
		OVERVIEW_COLUMNS.map(({ key }) => {
			const values = rows.map((row) => row.values[key]).filter((value) => value !== undefined);
			return [key, { min: Math.min(...values), max: Math.max(...values) }];
		}),
	);
	const head = OVERVIEW_COLUMNS.map(({ key, label }) => {
		const sorted = sort.key === key ? ` aria-sort="${sort.descending ? "descending" : "ascending"}"` : "";
		return `<th${sorted}><button type="button" data-sort="${key}">${escapeHtml(label ?? `${scenario} · ${format}`)}</button></th>`;
	}).join("");
	const body = rows
		.map(({ adapter, info, values }) => {
			const described = [info?.version, KIND_LABELS[info?.kind], builtWith(info?.install)].filter(Boolean).join(" · ");
			const name = info?.packages
				? `<a href="https://npmx.dev/package/${escapeHtml(info.packages[0])}">${escapeHtml(adapter)}</a>`
				: escapeHtml(adapter);
			const cells = OVERVIEW_COLUMNS.map(({ key, format: formatValue }) => {
				const value = values[key];
				if (value === undefined) return `<td class="none">—</td>`;
				return `<td class="num${value === range[key].min ? " best" : ""}">${formatValue(value)}<i class="databar" style="width:${(value / range[key].max) * 100}%"></i></td>`;
			}).join("");
			return `<tr><td>${name}<span class="sub">${escapeHtml(described)}</span></td>${cells}</tr>`;
		})
		.join("");
	$("overview-table").innerHTML =
		`<table><thead><tr><th>Library</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function renderSpeed() {
	const run = currentRun();
	const { scenario, format } = state;
	const described = scenarioInfo(scenario);
	$("speed-note").innerHTML =
		`<b>${escapeHtml(scenario)}</b> as <b>${escapeHtml(format)}</b>` +
		(described ? `: ${escapeHtml(described.description)}, ${described.width}×${described.height}. ` : ". ") +
		(format === "raw" ? "The raw format is the library's unencoded pixels, so this is the drawing alone. " : "") +
		`A dot is the mean time of one render on one runtime, on a log axis; the larger dot is ${escapeHtml(state.runtime)}.`;

	const rows = adapters
		.map((adapter) => ({
			adapter,
			selected: entryOf(run, adapter, scenario, format),
			points: data.runs.flatMap((r, index) => {
				const ms = msOf(r, adapter, scenario, format);
				return ms === undefined
					? []
					: [{ value: ms, series: `s${index + 1}`, selected: r === run, title: `${runtimeLabel(r)}: ${fmtMs(ms)}` }];
			}),
		}))
		.filter((row) => row.points.length > 0)
		.toSorted((a, b) => (a.selected?.stats.avgNs ?? Infinity) - (b.selected?.stats.avgNs ?? Infinity));
	if (rows.length === 0) {
		$("speed-plot").innerHTML = empty(`No library renders ${scenario} as ${format}.`);
		$("speed-table").innerHTML = "";
		return;
	}

	$("speed-plot").innerHTML =
		legend(
			data.runs.map((r, index) => ({ series: `s${index + 1}`, label: runtimeLabel(r) })),
			"dot",
		) +
		dotPlot(
			rows.map((row) => ({
				label: row.adapter,
				points: row.points,
				value: row.selected ? `<b>${fmtMs(row.selected.stats.avgNs / 1e6)}</b>` : "—",
			})),
		);

	const measured = rows.filter((row) => row.selected);
	const fastest = Math.min(...measured.map((row) => row.selected.stats.avgNs));
	$("speed-table").innerHTML = `<table>
		<thead><tr><th>Library</th><th>mean</th><th>median</th><th>p99</th><th>renders per second</th><th>against the fastest</th></tr></thead>
		<tbody>${measured
			.map(({ adapter, selected: { stats } }) => {
				const perSecond = 1e9 / stats.avgNs;
				return `<tr><td>${escapeHtml(adapter)}</td>
				<td class="num${stats.avgNs === fastest ? " best" : ""}">${fmtMs(stats.avgNs / 1e6)}</td>
				<td class="num">${fmtMs(stats.p50Ns / 1e6)}</td>
				<td class="num">${fmtMs(stats.p99Ns / 1e6)}</td>
				<td class="num">${perSecond >= 100 ? Math.round(perSecond).toLocaleString("en") : sig3(perSecond)}</td>
				<td class="num">${fmtRatio(stats.avgNs / fastest)}</td></tr>`;
			})
			.join("")}</tbody></table>`;
}

function renderEncoding() {
	const run = currentRun();
	const { scenario } = state;
	const format = RASTER_FORMATS.includes(state.format) ? state.format : "png";
	const rows = adapters
		.flatMap((adapter) => {
			const [total, draw] = [msOf(run, adapter, scenario, format), msOf(run, adapter, scenario, "raw")];
			if (total === undefined || draw === undefined) return [];
			// Two separate measurements: on a render the encoder barely touches, noise can put the raw one above.
			const encode = Math.max(0, total - draw);
			return [{ adapter, total, draw: total - encode, encode, bytes: entryOf(run, adapter, scenario, format).bytes }];
		})
		.toSorted((a, b) => a.total - b.total);

	$("encoding-note").innerHTML =
		(format === state.format
			? ""
			: `${escapeHtml(state.format)} has no raster encoder behind it, so this shows png. `) +
		`How a <b>${escapeHtml(scenario)}</b> ${escapeHtml(format)} splits on ${escapeHtml(state.runtime)}. ` +
		`Drawing is the time of the raw format, the same render stopped before the encoder; encoding is what the ${escapeHtml(format)} takes on top.`;
	if (rows.length === 0) {
		$("encoding-bars").innerHTML = empty(`No library renders ${scenario} as ${format} on ${state.runtime}.`);
		$("encoding-scatter").innerHTML = "";
		return;
	}

	$("encoding-bars").innerHTML =
		legend([
			{ series: "s2", label: "drawing" },
			{ series: "s1", label: "encoding" },
		]) +
		bars(
			rows.map(({ adapter, total, draw, encode }) => ({
				label: adapter,
				segments: [
					{ value: draw, series: "s2", title: `drawing: ${fmtMs(draw)}` },
					{ value: encode, series: "s1", title: `encoding: ${fmtMs(encode)}` },
				],
				value: `<b>${fmtMs(total)}</b> · ${Math.round((encode / total) * 100)}% encoding`,
			})),
		);

	const kinds = [...new Set(rows.map((row) => libraryInfo(row.adapter)?.kind))];
	$("encoding-scatter").innerHTML =
		legend(
			kinds.map((kind, index) => ({ series: `s${index + 1}`, label: KIND_LABELS[kind] ?? "library" })),
			"dot",
		) +
		scatter(
			rows.map(({ adapter, total, bytes }) => ({
				label: adapter,
				bytes,
				ms: total,
				series: `s${kinds.indexOf(libraryInfo(adapter)?.kind) + 1}`,
			})),
		);
}

function renderScenarios() {
	const run = currentRun();
	const { format } = state;
	const scenarios = [...new Set(run.benchmarks.map((b) => b.scenario))];
	$("scenarios-note").innerHTML =
		`Mean time per render as <b>${escapeHtml(format)}</b> on ${escapeHtml(state.runtime)}. ` +
		`Each column is shaded against its fastest library, which is marked: the deeper the shade, the more times slower.`;

	const fastest = Object.fromEntries(
		scenarios.map((scenario) => [
			scenario,
			Math.min(...adapters.map((adapter) => msOf(run, adapter, scenario, format) ?? Infinity)),
		]),
	);
	const body = adapters
		.filter((adapter) => scenarios.some((scenario) => entryOf(run, adapter, scenario, format)))
		.map(
			(adapter) =>
				`<tr><td>${escapeHtml(adapter)}</td>${scenarios
					.map((scenario) => {
						const ms = msOf(run, adapter, scenario, format);
						if (ms === undefined) return `<td class="none">—</td>`;
						const ratio = ms / fastest[scenario];
						// Shading runs out at 100 times the fastest.
						return heatCell(fmtMs(ms), Math.log(ratio) / Math.log(100), `${fmtRatio(ratio)} the fastest`);
					})
					.join("")}</tr>`,
		)
		.join("");
	$("scenarios-table").innerHTML = body
		? `<table class="matrix"><thead><tr><th>Library</th>${scenarios.map((s) => `<th>${escapeHtml(s)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`
		: empty(`No library renders ${format} on ${state.runtime}.`);
}

function renderRuntimes() {
	const body = adapters
		.map((adapter) => {
			// Only renders every runtime managed compare like with like.
			const shared = data.runs[0].benchmarks.filter(
				(b) => b.adapter === adapter && data.runs.every((run) => entryOf(run, adapter, b.scenario, b.format)),
			);
			const fastest = shared.map((b) => Math.min(...data.runs.map((run) => msOf(run, adapter, b.scenario, b.format))));
			const ratios = data.runs.map((run) =>
				shared.length === 0
					? undefined
					: Math.exp(
							sum(shared.map((b, i) => Math.log(msOf(run, adapter, b.scenario, b.format) / fastest[i]))) /
								shared.length,
						),
			);
			const best = Math.min(...ratios.filter((ratio) => ratio !== undefined));
			return `<tr><td>${escapeHtml(adapter)}</td>${ratios
				.map((ratio, index) => {
					if (ratio === undefined) {
						const loads = data.runs[index].libraries[adapter]?.status === "ok";
						return `<td class="none">${loads ? "—" : "does not load"}</td>`;
					}
					// Shading runs out at twice the time.
					return heatCell(fmtRatio(ratio), ratio === best ? 0 : ratio - 1);
				})
				.join("")}<td class="num none">${shared.length}</td></tr>`;
		})
		.join("");
	$("runtimes-table").innerHTML = `<table class="matrix">
		<thead><tr><th>Library</th>${data.runs.map((run) => `<th>${escapeHtml(runtimeLabel(run))}</th>`).join("")}<th>renders compared</th></tr></thead>
		<tbody>${body}</tbody></table>`;
}

/** The libraries that loaded on the selected runtime and have `field` measured, each with its name. */
function measuredLibraries(field) {
	return Object.entries(currentRun().libraries).flatMap(([adapter, info]) =>
		info.status === "ok" && info[field] ? [{ adapter, ...info }] : [],
	);
}

function renderColdStart() {
	const phases = [
		["import", "importMs", "s1"],
		["fonts", "fontsMs", "s2"],
		["images", "assetsMs", "s3"],
		["first render", "firstRenderMs", "s4"],
	];
	const rows = measuredLibraries("setup").toSorted((a, b) => coldStartMs(a.setup) - coldStartMs(b.setup));
	$("cold-start-bars").innerHTML =
		legend(phases.map(([label, , series]) => ({ series, label }))) +
		bars(
			rows.map(({ adapter, setup }) => ({
				label: adapter,
				segments: phases.map(([label, key, series]) => ({
					value: setup[key],
					series,
					title: `${label}: ${fmtMs(setup[key])}`,
				})),
				value: `<b>${fmtMs(coldStartMs(setup))}</b>`,
			})),
		);
}

function renderMemory() {
	const rows = measuredLibraries("memory").toSorted((a, b) => a.memory.peakBytes - b.memory.peakBytes);
	if (rows.length === 0) {
		$("memory-note").textContent = "";
		$("memory-bars").innerHTML = empty("This run did not measure memory.");
		return;
	}
	const idle = Math.max(...rows.map((row) => row.memory.idleBytes));
	$("memory-note").innerHTML =
		`Resident memory of a process on <b>${escapeHtml(state.runtime)}</b> that loads one library and renders the same image again and again. ` +
		`Idle is the runtime and the benchmark harness before the library is imported, up to ${fmtBytes(idle)} here; ` +
		`the number after the plus sign is what the library added on top by its peak.`;
	$("memory-bars").innerHTML =
		legend([
			{ series: "s0", label: "idle process" },
			{ series: "s2", label: "after setup and the first render" },
			{ series: "s1", label: `peak over ${rows[0].memory.renders} more renders` },
		]) +
		bars(
			rows.map(({ adapter, memory: { idleBytes, loadedBytes, peakBytes } }) => ({
				label: adapter,
				segments: [
					{ value: idleBytes, series: "s0", title: `idle: ${fmtBytes(idleBytes)}` },
					{ value: loadedBytes - idleBytes, series: "s2", title: `after setup: ${fmtBytes(loadedBytes)}` },
					{ value: Math.max(0, peakBytes - loadedBytes), series: "s1", title: `peak: ${fmtBytes(peakBytes)}` },
				],
				value: `<b>${fmtBytes(peakBytes)}</b> · +${fmtBytes(peakBytes - idleBytes)}`,
			})),
		);
}

function renderInstall() {
	const rows = measuredLibraries("install").toSorted((a, b) => a.install.bytes - b.install.bytes);
	if (rows.length === 0) {
		$("install-bars").innerHTML = empty("This run did not measure install size.");
		return;
	}
	const series = { "native addon": "s1", WebAssembly: "s2", JavaScript: "s3" };
	$("install-bars").innerHTML =
		legend(Object.entries(series).map(([label, s]) => ({ series: s, label }))) +
		bars(
			rows.map(({ adapter, install, packages }) => ({
				label: adapter,
				title: (packages ?? []).join(" + "),
				segments: [{ value: install.bytes, series: series[builtWith(install)], title: builtWith(install) }],
				value: `<b>${fmtBytes(install.bytes)}</b> · ${install.packages} package${install.packages === 1 ? "" : "s"}`,
			})),
		);
}

function renderSupport() {
	const run = currentRun();
	const body = adapters
		.map((adapter) => {
			const formatCells = formats
				.map((format) => {
					const rendered = run.benchmarks.some((b) => b.adapter === adapter && b.format === format);
					const failed = run.unsupported.filter((u) => u.adapter === adapter && u.format === format);
					if (!rendered) return `<td class="none">–</td>`;
					return failed.length === 0
						? `<td class="yes">●</td>`
						: `<td class="yes" title="${escapeHtml(`fails for ${failed.map((u) => u.scenario).join(", ")}`)}">◐</td>`;
				})
				.join("");
			const runtimeCells = data.runs
				.map((r) => {
					const info = r.libraries[adapter];
					if (!info) return `<td class="none">–</td>`;
					return info.status === "ok"
						? `<td class="yes">●</td>`
						: `<td class="none" title="${escapeHtml(info.error)}">✕</td>`;
				})
				.join("");
			return `<tr><td>${escapeHtml(adapter)}</td>${formatCells}${runtimeCells}</tr>`;
		})
		.join("");
	$("support-table").innerHTML = `<table class="matrix">
		<thead><tr><th>Library</th>${formats.map((f) => `<th>${escapeHtml(f)}</th>`).join("")}${data.runs.map((r) => `<th>${escapeHtml(runtimeLabel(r))}</th>`).join("")}</tr></thead>
		<tbody>${body}</tbody></table>`;
}

/** Everything a library failed at, on any runtime. */
function renderSupportGaps() {
	const row = (cells) => `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`;
	const gaps = data.runs.flatMap((run) => [
		...Object.entries(run.libraries).flatMap(([adapter, info]) =>
			info.status === "unsupported" ? [row([adapter, runtimeLabel(run), "does not load", info.error])] : [],
		),
		...run.unsupported.map((u) => row([u.adapter, runtimeLabel(run), `${u.scenario} · ${u.format}`, u.reason])),
	]);
	$("support-gaps").innerHTML =
		gaps.length === 0
			? `<p class="note">Every library rendered every format it lists, for every scenario, on every runtime.</p>`
			: `<details><summary>${gaps.length} thing${gaps.length === 1 ? "" : "s"} a library could not do</summary>
				<div class="table-wrap"><table class="text"><thead><tr><th>Library</th><th>Runtime</th><th>What</th><th>Why</th></tr></thead><tbody>${gaps.join("")}</tbody></table></div></details>`;
}

function renderGallery() {
	const run = galleryRun();
	const { scenario } = state;
	const { width, height } = scenarioInfo(scenario) ?? {};
	const rendered = adapters.flatMap((adapter) => {
		const entry = entryOf(run, adapter, scenario, "png");
		return entry ? [{ adapter, bytes: entry.bytes }] : [];
	});
	$("gallery-note").innerHTML =
		`What each library drew for <b>${escapeHtml(scenario)}</b>: its PNG from ${escapeHtml(runtimeLabel(run))}, with the size of the file.`;
	$("gallery-figures").innerHTML = rendered
		.map(
			({ adapter, bytes }) => `<figure>
			<img src="./gallery/outputs/${encodeURIComponent(adapter)}/${encodeURIComponent(scenario)}.png" alt="${escapeHtml(`${scenario} drawn by ${adapter}`)}" loading="lazy" width="${width ?? ""}" height="${height ?? ""}" />
			<figcaption><span>${escapeHtml(adapter)}</span><span class="mono muted">${bytes === undefined ? "" : fmtBytes(bytes)}</span></figcaption>
		</figure>`,
		)
		.join("");

	const validation =
		data.validations.find((v) => runtimeLabel(v) === runtimeLabel(run)) ?? data.validations.find(Boolean);
	const pairs = validation?.crossLibrary.filter((pair) => pair.scenario === scenario) ?? [];
	if (pairs.length === 0) {
		$("similarity").innerHTML = empty("This run has no comparison for this scenario.");
		return;
	}
	const difference = (a, b) =>
		pairs.find((p) => (p.adapterA === a && p.adapterB === b) || (p.adapterA === b && p.adapterB === a))?.diffRatio;
	const compared = adapters.filter((adapter) => pairs.some((p) => p.adapterA === adapter || p.adapterB === adapter));
	$("similarity").innerHTML = Object.entries(Object.groupBy(compared, (adapter) => libraryInfo(adapter)?.kind))
		.map(
			([kind, group]) => `<div class="table-wrap"><table class="matrix">
			<thead><tr><th>${escapeHtml(KIND_LABELS[kind] ?? "")}</th>${group.map((adapter) => `<th>${escapeHtml(adapter)}</th>`).join("")}</tr></thead>
			<tbody>${group
				.map(
					(row) =>
						`<tr><td>${escapeHtml(row)}</td>${group
							.map((column) => {
								const ratio = difference(row, column);
								if (ratio === undefined) return `<td class="none">–</td>`;
								// Shading runs out at 30% of the pixels.
								return `<td class="num heat" style="--heat:${Math.min(1, ratio / 0.3) * HEAT_MAX}">${(ratio * 100).toFixed(2)}%</td>`;
							})
							.join("")}</tr>`,
				)
				.join("")}</tbody></table></div>`,
		)
		.join("");
}

/** Renders every section that follows the selection. */
function render() {
	renderOverview();
	renderSpeed();
	renderEncoding();
	renderScenarios();
	renderColdStart();
	renderMemory();
	renderInstall();
	renderSupport();
	renderGallery();
}

// Page

/** Fills a select and binds it to a `state` key that the URL carries, so a view can be linked to. */
function bindSelect(id, key, options, fallback) {
	const select = $(id);
	for (const option of options) select.append(new Option(option, option));
	const requested = new URLSearchParams(location.search).get(key);
	state[key] = options.includes(requested) ? requested : fallback;
	select.value = state[key];
	select.addEventListener("change", () => {
		state[key] = select.value;
		const params = new URLSearchParams(location.search);
		params.set(key, select.value);
		history.replaceState(null, "", `?${params}${location.hash}`);
		render();
	});
}

function setupTheme() {
	$("theme-toggle").addEventListener("click", () => {
		const isDark = document.documentElement.classList.toggle("dark");
		localStorage.setItem("theme", isDark ? "dark" : "light");
	});
}

/** Marks the link of the section being read. */
function setupNav() {
	const links = new Map(
		[...document.querySelectorAll(".toolbar nav a")].map((link) => [link.getAttribute("href").slice(1), link]),
	);
	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				for (const [id, link] of links) link.toggleAttribute("aria-current", id === entry.target.id);
			}
		},
		// A band a third of the way down the window: the section crossing it is the one being read.
		{ rootMargin: "-30% 0px -65% 0px" },
	);
	for (const id of links.keys()) observer.observe($(id));
}

async function init() {
	setupTheme();
	const response = await fetch("./data.json");
	if (!response.ok) {
		$("meta").textContent = "No published results yet: run the GitHub Actions benchmark workflow.";
		return;
	}
	data = await response.json();
	adapters = [...new Set(data.runs.flatMap((run) => Object.keys(run.libraries)))];
	for (const run of data.runs) {
		lookups.set(run, new Map(run.benchmarks.map((b) => [comboKey(b.adapter, b.scenario, b.format), b])));
	}

	const [first] = data.runs;
	const rounds = new Set(data.runs.map((run) => run.rounds ?? 1));
	$("meta").textContent = [
		`generated ${new Date(data.generated).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" })}`,
		`${first.platform.os.split(" ")[0]} ${first.platform.arch}`,
		first.platform.cpu,
		rounds.size === 1 && !rounds.has(1) ? `${[...rounds][0]} interleaved rounds` : "",
	]
		.filter(Boolean)
		.join(" · ");
	$("built").innerHTML = data.commit
		? `built from <a href="${REPO_URL}/commit/${escapeHtml(data.commit)}">${escapeHtml(data.commit.slice(0, 7))}</a>`
		: "built from a local run";

	const notices = [
		new Set(data.runs.map((run) => run.platform.cpu)).size > 1 &&
			"These runs were measured on different machines: compare libraries within one runtime, not runtimes with each other.",
		data.runs.some((run) => run.quick) &&
			"Some of these runs were made in quick mode, with a fraction of the samples: treat the numbers as indicative.",
	].filter(Boolean);
	$("notices").innerHTML = notices.map((notice) => `<p class="notice">${escapeHtml(notice)}</p>`).join("");

	const scenarios = [...new Set(data.runs.flatMap((run) => run.benchmarks.map((b) => b.scenario)))];
	formats = [...new Set(data.runs.flatMap((run) => run.benchmarks.map((b) => b.format)))];
	bindSelect("runtime-select", "runtime", data.runs.map(runtimeLabel), runtimeLabel(galleryRun()));
	bindSelect("scenario-select", "scenario", scenarios, scenarios.includes("og-card") ? "og-card" : scenarios[0]);
	bindSelect("format-select", "format", formats, formats[0]);

	$("overview-table").addEventListener("click", (event) => {
		const key = event.target.closest("button[data-sort]")?.dataset.sort;
		if (!key) return;
		state.sort = { key, descending: state.sort.key === key && !state.sort.descending };
		renderOverview();
		// The table was rebuilt, and with it the button that had the focus.
		$("overview-table").querySelector(`button[data-sort="${key}"]`).focus();
	});

	renderRuntimes();
	renderSupportGaps();
	render();
	// The sections are empty until now, and an empty section is nowhere to be read.
	setupNav();
}

void init();
