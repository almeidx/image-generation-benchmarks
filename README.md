# image-generation-benchmarks

Fair, reproducible benchmarks for JavaScript image generation libraries — across runtimes,
scenarios, and output formats, with pixel-level output validation.

The goal is not a single winner: it's giving you a grounded answer to **"which library fits my
use case?"** — fastest steady-state throughput, cheapest cold start, broadest format support,
most portable across runtimes, or fewest native dependencies.

## Candidates

| Library                                                                                     | Paradigm              | Engine                     | Encodes                    |
| ------------------------------------------------------------------------------------------- | --------------------- | -------------------------- | -------------------------- |
| [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas)                                   | Canvas API            | Skia (native, N-API)       | png, jpeg, webp, avif, svg |
| [skia-canvas](https://github.com/samizdatco/skia-canvas)                                    | Canvas API            | Skia (native, N-API)       | png, jpeg, webp, svg       |
| [canvas](https://github.com/Automattic/node-canvas) (node-canvas)                           | Canvas API            | Cairo (native)             | png, jpeg, svg             |
| [canvaskit-wasm](https://www.npmjs.com/package/canvaskit-wasm)                              | Canvas API            | Skia (WebAssembly)         | png, jpeg\*                |
| [pureimage](https://github.com/joshmarinacci/node-pureimage)                                | Canvas API            | Pure JavaScript            | png, jpeg                  |
| [takumi](https://github.com/kane50613/takumi) (@takumi-rs/core)                             | Declarative (JSX/CSS) | Rust (N-API)               | png, jpeg, webp, svg       |
| takumi-wasm (@takumi-rs/wasm)                                                               | Declarative (JSX/CSS) | Rust (WebAssembly)         | png, jpeg, svg†            |
| [satori](https://github.com/vercel/satori) + [resvg-js](https://github.com/yisibl/resvg-js) | Declarative (JSX/CSS) | Yoga + resvg (native)      | png, svg                   |
| satori-wasm (satori + @resvg/resvg-wasm)                                                    | Declarative (JSX/CSS) | Yoga + resvg (WebAssembly) | png                        |

Every library also has a `raw` row: its own unencoded pixels, to time drawing apart from encoding
(see below).

\* canvaskit-wasm is benchmarked through its Canvas2D emulation, which can only encode png and
jpeg, and on the package's `full` build, because the default build has no jpeg encoder. WebP is
only reachable through CanvasKit's own drawing API, which the shared canvas scenarios cannot
drive.

† takumi's WebAssembly build encodes WebP losslessly only and ignores `quality`, so it cannot
use the shared encode settings and is left out.

The two WebAssembly rows are the library above them, built for where a native addon cannot
load (edge runtimes, browsers). Here they run on the same server runtimes as everything else,
so they show what the build costs, not how an edge runtime performs.

Deliberately excluded: `sharp`, an image _processing_ library, a different category from
drawing/layout engines; and packages that wrap a candidate already here (`takumi-js` over the
two takumi builds, `@vercel/og` over satori and resvg-wasm).

## How fairness is enforced

- **Same inputs everywhere.** Every scenario is defined once, with both an imperative
  `canvas(ctx)` implementation and a declarative element tree (consumed directly by satori,
  converted via `fromJsx` by takumi — that conversion is timed, because it is the first thing
  takumi's own `render(<jsx />)` does). Identical fonts (committed Inter TTFs), identical sample
  images, identical coordinates and colors.
- **The timed unit is identical:** scenario input → encoded image buffer, using each library's
  maintainer-recommended async path (`canvas.encode()`, `canvas.toBuffer()`, callback
  `toBuffer`, `renderer.render()`, `satori()` + `Resvg.render()`).
- **Drawing is also timed without an encoder.** The `raw` format is the same render, returned
  as the library's own pixel buffer (`canvas.data()`, `toBuffer("raw")`, `getImageData()`,
  `bitmap.data`, `format: "raw"`, `Resvg.render().pixels`) instead of an encoded file. Channel
  order and alpha premultiplication are whatever the library keeps; the frame is always
  width × height × 4 bytes.
- **Cold start and memory are measured in a process of their own.** For each library the
  harness starts a fresh process that loads nothing else (`src/runner/probe.ts`) and times
  module import, font registration, image decoding and the first render: the _cold-start cost_,
  a metric in its own right (serverless!) and never mixed into the steady-state numbers. The
  same process then renders the image 25 more times and reports its resident memory: before the
  library was imported, after the first render, and its high-water mark. Neither can be read in
  the process that runs the benchmarks, where a library finds the modules it shares with an
  earlier one already loaded and resident memory is everyone's.
- **Install footprint** is the size of a library's packages and everything they depend on, as
  the run's package manager laid them out in `node_modules` for this platform (pnpm for Node,
  `bun install`, `deno install`), with the number of packages and whether any of it is a native
  addon or WebAssembly.
- **Identical encode settings** (quality 80) wherever the format takes a quality parameter.
  PNG has none in common: libraries default to different compression effort, and some dither
  gradients, so the same picture comes out several times larger from one library than from
  another. The report lists the size of every output next to the timings, so a fast encode
  can be read against the bytes it produced.
- **Feature gaps are findings, not crashes.** Every adapter × scenario × format combination is
  preflighted; failures, and outputs whose bytes aren't the requested format, are recorded as
  `unsupported` and reported. A library that can't load on a runtime (e.g. native modules on
  Deno without `--allow-scripts`) is reported the same way.
- **Pinned versions** (Renovate keeps them fresh in grouped PRs whose benchmark impact is
  posted as a PR comment).

## Scenarios

| Scenario          | Exercises                                                    | Paradigms        |
| ----------------- | ------------------------------------------------------------ | ---------------- |
| shapes            | rect/rounded-rect/circle fills, translucency, borders        | both             |
| gradients         | linear + radial gradients, full-bleed and clipped            | both             |
| text              | weights, sizes, centering, multi-line body copy              | both             |
| image-compositing | photo cover-scaling, overlay, circular avatar clip           | both             |
| og-card           | the realistic 1200×630 social-card workload                  | both             |
| bezier-paths      | 240 cubic beziers + 80 arcs + dashed quadratics (seeded)     | canvas only      |
| flex-layout       | content-sized boxes, wrapped and clamped text, wrapping rows | declarative only |

The scenarios both paradigms draw position every box absolutely and break text into lines by
hand, so that a canvas library and a layout engine produce the same picture. That leaves a
layout engine's main job out, which is what `flex-layout` times.

## Output validation

Two layers, by design:

1. **Per-library baselines (CI-failing).** Each library's PNG output is compared
   (pixelmatch) against its own committed baseline in `baselines/`. A dependency bump that
   changes rendering fails CI until the baseline is regenerated and the change reviewed.
   Threshold: 0.5% of pixels. To regenerate without a local linux+node setup, add the
   `regenerate-baselines` label to the PR (see CI below).
2. **Cross-library similarity (report-only).** Pairwise pixel diffs within each paradigm group.
   Rasterizers legitimately differ in antialiasing and font rendering, so this never fails CI —
   but a large divergence (like pureimage skipping the dashed-stroke pass) is surfaced in the
   report and the diff-image gallery.

## Running locally

```sh
pnpm install
pnpm bench            # full mitata run  → results/<runtime>.json
pnpm bench:quick      # fast indicative run
pnpm validate         # render + compare against committed baselines
pnpm report           # aggregate results/*.json → results/RESULTS.md + site data
pnpm baselines:update # regenerate baselines (linux + node, review the diff!)
```

The dashboard is the static site in `site/public`, which reads the data `pnpm report` writes:
serve that directory with any static file server to see your own results.

Checks (also run on every PR): `pnpm typecheck`, `pnpm lint`, `pnpm fmt:check` (oxlint +
oxfmt, tab-indented).

Same harness on other runtimes:

```sh
bun src/runner/bench.ts --quick
deno install --allow-scripts && deno run -A src/runner/bench.ts --quick
```

Useful flags: `--adapters napi-rs-canvas,takumi`, `--scenarios og-card`, `--out file.json`.

To compare runtimes (or two checkouts) fairly on one machine, run them in interleaved rounds
and report on the result:

```sh
# runtimes: one checkout, several runtimes
node src/runner/rounds.ts --rounds 3 --out results/rounds.json --arm . --arm .=bun
pnpm report

# A/B: two checkouts (base first), same runtime
node src/runner/rounds.ts --quick --rounds 5 --out /tmp/rounds.json --arm ../base --arm .
pnpm compare /tmp/rounds.json
```

## CI

- **`bench.yml`** (push to main / manual / **weekly**): benchmarks Node 24/26, Bun, and Deno
  in **one job on one runner**, in three interleaved rounds (`src/runner/rounds.ts`: every
  runtime once per round, in rotating order), so the dashboard's runtime columns compare
  runtimes rather than whichever VM each one happened to draw. The job then validates every
  runtime against the baselines and uploads artifacts; a report job merges the rounds into
  `RESULTS.md` (also the job summary) and site data; a deploy job publishes the dashboard to
  GitHub Pages at <https://almeidx.github.io/image-generation-benchmarks/>. The weekly schedule
  keeps the published dashboard fresh even with no merges to main; a newer push cancels a run
  still in progress.
- **`pr-bench.yml`** (pull requests): benchmarks base and head on the same runner (quick mode)
  and posts a sticky comment with the diff, isolating the effect of the change. The two are
  measured in five interleaved rounds — each round a fresh base process and a fresh head
  process, in alternating order — so every benchmark's base and head samples are taken close
  together in time, and one unlucky process is one round of five. Each side runs under the
  Node version its own `.node-version` pins, so a Node bump is measured like any other change
  (Bun and Deno only run on the dashboard). Each round gives a head/base
  ratio per benchmark; the comment reports the **median ratio** and the range across rounds, and
  only flags 🚀/⚠️ when the median clears ±15% _and_ every round moved in the same direction —
  so unrelated PRs (dependency bumps that don't touch rendering) stop surfacing phantom
  regressions. Library version bumps and support changes are called out. The comment updates
  in place on each push. A flagged ⚠️ regression **fails the job**, which holds the PR — and
  Renovate's automerge — for a human. To accept it, add the **`perf-accepted` label** and
  re-run the failed job.
- **`perf-drift.yml`** (**weekly**, or manual `workflow_dispatch`): the PR comment only ever
  compares against the PR's immediate parent, so a small regression that merges becomes the new
  normal and hides; over many merges that drift compounds invisibly. This job benchmarks main
  against a pinned reference commit (the SHA in `baselines/perf-reference`) with both sides
  measured in the same job on the same runner, in the same interleaved rounds as the PR
  benchmark, and flags anything beyond ±10% that every round agrees on. Drift opens or
  updates a single `perf-drift` issue; a clean run closes it. Each side runs under the Node
  version its own commit pins, so Node upgrades are part of the signal. To re-bless — accept the current
  performance as the new normal — point the file at a newer main commit in a reviewed PR:
  `git rev-parse origin/main > baselines/perf-reference`.
- **`regenerate-baselines.yml`** (add the **`regenerate-baselines` label** to a PR): the one
  manual step that used to block self-running. When a PR changes rendering, `validate` fails and
  the pixel baselines have to be regenerated on linux + node. Label the PR and this regenerates
  the pixel baselines on the runner, pushes them to the PR branch, and comments with exactly
  which renders changed (diff images uploaded as the `baseline-diffs` artifact). You review the
  rendering diff and merge — nothing to hand-crank. Same-repo branches only (a fork's token
  can't push back).

No time is ever compared with a time from a different job: GitHub-hosted runners land on
different CPU models (a 1.6× spread has been observed for the same benchmark), so every
comparison above is between two things measured in one job on one machine. Every job pins its
runner image (`ubuntu-26.04`) instead of `ubuntu-latest`, so moving to a new image is a
reviewed change and not a silent shift in the numbers.

## Adding a library or scenario

- **Library:** add `src/adapters/<name>.ts` exporting an `Adapter` (`src/adapters/types.ts`);
  canvas libraries only supply fonts, image decoding, and surfaces to `defineCanvasAdapter`
  (`src/adapters/canvas.ts`). Register it in `src/adapters/index.ts`, add the pinned
  dependency, run `pnpm baselines:update`, and add the package to the `candidate libraries`
  group in `.github/renovate.jsonc`.
- **Scenario:** add `src/scenarios/<name>.ts` exporting a `Scenario` with a `canvas` and/or
  `declarative` implementation (an adapter runs a scenario iff it implements the adapter's
  kind), register it in `src/scenarios/index.ts`, and regenerate baselines. Keep both
  implementations visually equivalent and avoid APIs outside the `Canvas2D` surface in
  `src/scenarios/types.ts`.

## License

Benchmark code: MIT. Inter font: SIL OFL 1.1 (see `assets/fonts/LICENSE.txt`). The dashboard's
Atkinson Hyperlegible Next and Mono fonts: SIL OFL 1.1 (see `site/public/fonts`).
Sample images are generated deterministically by `scripts/generate-assets.ts`.
