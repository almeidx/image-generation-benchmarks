# image-generation-benchmarks

Benchmarks for JavaScript libraries that draw images on a server: speed, cold start, memory,
install size and format support, on Node, Bun and Deno.

Results: <https://almeidx.github.io/image-generation-benchmarks/>

## Libraries

| Name           | Package                         | Input      | Engine        |
| -------------- | ------------------------------- | ---------- | ------------- |
| napi-rs-canvas | `@napi-rs/canvas`               | Canvas API | Skia, native  |
| skia-canvas    | `skia-canvas`                   | Canvas API | Skia, native  |
| node-canvas    | `canvas`                        | Canvas API | Cairo, native |
| canvaskit-wasm | `canvaskit-wasm` (`full` build) | Canvas API | Skia, wasm    |
| pureimage      | `pureimage`                     | Canvas API | JavaScript    |
| takumi         | `@takumi-rs/core`               | JSX + CSS  | Rust, native  |
| takumi-wasm    | `@takumi-rs/wasm`               | JSX + CSS  | Rust, wasm    |
| satori         | `satori` + `@resvg/resvg-js`    | JSX + CSS  | resvg, native |
| satori-wasm    | `satori` + `@resvg/resvg-wasm`  | JSX + CSS  | resvg, wasm   |

Not included: `sharp` (image processing, not drawing) and wrappers around a library already
here (`takumi-js`, `@vercel/og`).

## What is measured

- **Render time**, per library × scenario × format, with the same fonts, images and encode
  quality (80) for everyone. The `raw` format is the unencoded pixels, so it times drawing
  without the encoder.
- **File size** of every output. Libraries compress PNG with different effort, so read PNG
  times next to the sizes.
- **Cold start and memory**, in a fresh process per library: import, fonts, images, first
  render, then peak memory over 25 more renders.
- **Install size**: the library's packages and all their dependencies in `node_modules`.
- **Support**: a format or scenario a library cannot render is reported, not skipped.

Scenarios: `shapes`, `gradients`, `text`, `image-compositing`, `og-card`, `bezier-paths`
(canvas only) and `flex-layout` (JSX + CSS only).

Each library's PNG output is compared against its committed baseline in `baselines/`; more
than 0.5% of pixels differing fails CI.

## Running

```sh
pnpm install
pnpm bench:quick   # or `pnpm bench` for the full run
pnpm validate      # compare outputs against the baselines
pnpm report        # results/RESULTS.md and the dashboard's data
```

Other runtimes: `bun src/runner/bench.ts`, `deno run -A src/runner/bench.ts`.
Flags: `--adapters takumi,satori`, `--scenarios og-card`, `--out file.json`.

To see the dashboard, serve `site/public` with any static file server.

To compare two checkouts or several runtimes on one machine:

```sh
node src/runner/rounds.ts --quick --rounds 5 --out /tmp/rounds.json --arm ../base --arm .
pnpm compare /tmp/rounds.json
```

## CI

Times are only ever compared within one job on one runner, in interleaved rounds: GitHub's
runners differ too much from each other.

- `bench.yml` (push to main, weekly): benchmarks every runtime and publishes the dashboard.
- `pr-bench.yml` (pull requests): benchmarks base against head and comments the difference. A
  regression fails the job; the `perf-accepted` label accepts it. A render that no longer
  matches its baseline also fails it, and is shown next to the baseline in the pull request's
  Artifacts tab.
- `perf-drift.yml` (weekly): benchmarks main against the commit in `baselines/perf-reference`
  and opens an issue on drift. Point the file at a newer commit to accept.
- `regenerate-baselines.yml` (`regenerate-baselines` label on a PR): regenerates the baselines
  on the branch and comments what changed.

## Adding a library or scenario

- **Library:** add `src/adapters/<name>.ts`, register it in `src/adapters/index.ts`, pin the
  dependency, add it to the Renovate group, run `pnpm baselines:update`.
- **Scenario:** add `src/scenarios/<name>.ts` with a `canvas` and/or `declarative`
  implementation, register it in `src/scenarios/index.ts`, run `pnpm baselines:update`.

## License

Code: MIT. Fonts (Inter, Atkinson Hyperlegible): SIL OFL 1.1, see `assets/fonts` and
`site/public/fonts`.
