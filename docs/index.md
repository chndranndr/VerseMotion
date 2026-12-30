# Working on VerseMotion

## Task workflow

Start with the part that changed, not a full benchmark. For documentation, open the changed links. For the reference app, run `npm run check` (ESLint, TypeScript, LRC parser). For Studio changes, start with the affected crate or editor/bridge checks below. For renderer or timing changes, run the relevant adapter test and include a case that should fail: for example, a shifted audio marker must not pass the sync check. Use only generated fixtures; never commit private tracks, keys or renders.

The [implementation guide](IMPLEMENTATION.md) describes planned milestones. The [current app and design map](../README.md), [verification guide](TESTING.md) and [M0 renderer decision](decisions/001-render-engine.md) separate shipped behavior, evidence and proposals. Do not infer renderer selection from unit tests. For a shared contract or renderer decision, get a second review and record which profiles and devices were actually exercised.

## Prepare only the surface you need

- **Node / React:** use Node 24 (CI: 24.12.0) and `npm ci` once in a fresh checkout. Use `npm run engine` for the 1.x upload form or `npm run dev` for Remotion Studio. See [platform caveats](TESTING.md). Do not reinstall on each task.
- **Media:** FFmpeg/FFprobe with libx264, AAC, libass and a regular DejaVu Sans font; Fontconfig can locate it, or pass `--font <file.ttf>`. `npm run doctor -- --backend ass` checks available codecs/filters, not visual parity.
- **Remotion export:** use `npx --no-install remotion browser ensure` when Chromium is missing, or point `VERSEMOTION_BROWSER` at an existing compatible executable. Run `npm run doctor -- --backend remotion`. If interface enumeration is denied, use a compatible runner, not a patch that fabricates host interfaces. No browser is required for parser/lint.
- **Native M0 experiment / Studio:** use Rust 1.91.1 (with rustup: `rustup toolchain install 1.91.1 --profile minimal` if missing), a C++ linker, pkg-config, FreeType and Fontconfig headers. Run `cargo +1.91.1 build --release --locked --manifest-path experiments/native-render/Cargo.toml`, then replace `build` with `test`. Skia is pinned by Cargo.lock; its first build may download artifacts. If reusing a compatible build cache, set `CARGO_TARGET_DIR` and point `VERSEMOTION_NATIVE_BIN` at that release binary. Expose the same Rust toolchain on PATH to the [preflight](../tools/benchmark/PREFLIGHT.md). Studio worker uses the same pinned Skia build; its own lockfile and commands are below. No Docker, global agent installation or online account is required for routine checks.

## Studio local build and launch

Reuse the prepared Node 24 and Rust 1.91.1 toolchains and existing caches. Only
if editor dependencies are missing, install its locked dependencies with
`npm --prefix studio/editor ci` (may require network); do not reinstall the
reference app, Rust or Skia on each task. Never silently install system packages.
Use the existing host-local cache environment when available. No absolute
machine paths belong in committed configs.

From the repository root:

```sh
cargo +1.91.1 build --release --locked --offline --manifest-path studio/worker/Cargo.toml
npm --prefix studio/editor run build
mkdir -p .tmp
demo=$(mktemp -d .tmp/studio-XXXXXX)
mkdir "$demo/media" "$demo/exports"
cp docs/examples/first-cut.versemotion.json "$demo/"
ffmpeg -v error -filter_threads 1 -f lavfi -i color=c=navy:s=1920x1080 -frames:v 1 -threads 1 "$demo/media/cover.png"
ffmpeg -v error -f lavfi -i anoisesrc=amplitude=0.04:seed=19 -t 3 -ar 48000 "$demo/media/track.wav"
worker="${CARGO_TARGET_DIR:-$PWD/studio/worker/target}/release/versemotion-worker"
node studio/bridge/server.mjs --project "$demo/first-cut.versemotion.json" \
  --worker "$worker" --editor-dir studio/editor/dist --output-dir "$demo/exports"
```

Use the exact local URL printed by the bridge; its session fragment is private.
The [bridge](../studio/bridge/README.md) binds loopback only and opens the
explicitly chosen starting document. Click **New project**, choose one image
plus audio or a video with embedded audio, choose 1080p landscape/portrait at 30 fps and
optionally provide LRC. Confirm creating a new project folder under the
original starting document's parent. The editor copies only the chosen local
files (128 MiB/media, 1 MiB/LRC) with fixed names, validates their streams,
and publishes a complete new document before switching its active handle.
Existing projects and prior exports are preserved. Use a dedicated writable
project parent with space for those copies; the original file remains the
startup document on a subsequent launch unless you pass the new path.
**Open** can also select verified documents beside the starting file or the
standard project file in a direct child folder. The catalog is bounded to the
launch folder, not the computer. The bridge validates and persists unsaved
drafts under its private, local `.versemotion-recovery/` directory. On launch,
restore or discard the offered draft; restoring does not modify the saved
document until explicit Save. Keep the same launch folder to recover it.
This is a browser development shell, not a native desktop picker. Ctrl+C stops the local server.
The legacy `npm run engine` path remains separate.

For an already-built worker, see [worker commands](../studio/worker/README.md)
for `new`, `inspect`, `analyze`, `frame`, `export`, `relink` and `import-lrc`.
A private persistent session serves preview seeks without changing export
semantics; hit geometry uses project-pixel coordinates and must match the
returned document/revision/frame. The headless creator does not copy media:
it references selected existing files relative to the fresh output project
directory, and refuses overwrite. Keep
edited documents beside the source so relative asset paths remain valid. Preview and
export use the same frame evaluation, not a separate approximate compositor.
See [preview package](../studio/packaging/README.md) for platform-specific local
staging and host checks (Linux verified; Windows x64 source path). The optional
[native Tauri/Wry shell](../studio/desktop/README.md) builds separately from the
worker/editor and requires the relevant platform's development packages and
graphical session for window tests; it does not build an installer. The
[native host acceptance workflow](../studio/desktop/ci/README.md) is a test
recipe on a separate opt-in branch only. Do not trigger it without agreement
on runner use; ordinary feature pushes and PRs do not schedule these jobs.
Windows-native execution and clean-host installers remain unverified.

For optional scoped edits, the [fake-provider demo](../studio/ai/README.md)
remains offline by default. The [external AI paths](AI_INTEGRATION.md) in the
direct bridge require explicit opt-in (`--enable-openai`), compatible text/image model
IDs, a server-side credential and one reviewed confirmation per possible paid
request. The staged browser and desktop launchers use the value-taking
`--enable-openai true` option instead; both forms require explicit model selection. Artwork is prompt-only, low-quality, one PNG with one of three fixed
sizes. The bridge independently decodes it, and a separate local Apply/Undo
and Save control the new image reference. Use synthetic assets and injected
transport in routine verification; no actual API requests, keys or charges.
Every launcher retains the offline default.

## Evidence on demand

| Question | Command | What it proves |
| --- | --- | --- |
| Does this checkout have its expected tools? | `npm run doctor` (all), or append `-- --backend common\|ass\|remotion\|native` (pick one) | Local guide/receipt paths and host prerequisites; no install, render or tracked writes. A failed optional backend need not block unrelated work. |
| Did Studio timing/validation regress? | `cargo +1.91.1 test --locked --offline --manifest-path studio/core/Cargo.toml` | Exact timing, ordering, missing/relink and local path checks. |
| Did audio/draw regress? | `cargo +1.91.1 test --locked --offline --manifest-path studio/audio/Cargo.toml` or `studio/draw/Cargo.toml` | Targeted feature and drawing checks, including glyph extents versus actual pixels; no full-song visual or speed claim. |
| Did the worker constructor or jobs regress? | `cargo +1.91.1 test --locked --offline --manifest-path studio/worker/Cargo.toml` | Local project creation, media validation, waveform, cancellation and job boundaries. |
| Does persistent preview handle video/repeated seeks and asset changes? | `VERSEMOTION_WORKER="$worker" python3 studio/worker/tests/preview_session.py` | Real-worker regression for VFR seeks, asset/font replacement and session failure/cleanup. Refer to the [preview benchmark notes](../studio/worker/benchmarks/README.md). |
| Does the actual worker export correctly? | `python3 studio/tests/m1_blackbox.py --worker "$worker"` | Synthetic media correctness, orientation, sync, seeking and failure handling; independent of M0 speed. |
| Does the actual browser/bridge/worker agree? | `node studio/tests/m2_bridge_blackbox.mjs --worker "$worker" --bridge studio/bridge/server.mjs --editor-dir studio/editor/dist --new-project` | Real loopback HTTP, synthetic media, Chromium UI and bounded new-project creation (default path /usr/bin/chromium; override --chromium). The explicit --api-only flag omits browser evidence. |
| Did editor controls regress? | `npm --prefix studio/editor test` and `npm --prefix studio/editor run build` | Editor model/history/type checks, not end-to-end playback. |
| Is the local bridge contract intact? | `node --test studio/bridge/bridge.test.mjs studio/bridge/preview-session.test.mjs` | Transport, authorization, immutable snapshot, correlated persistent preview, cancellation, staged uploads/document switching and no-clobber; stub-worker checks alone do not prove pixels. |
| Does caption interaction match the native frame and persist edits? | `python3 studio/editor/tests/canvas-native.py --worker "$worker" --chromium /usr/bin/chromium` | Real Chromium/Playwright and native worker; drag, cancel, undo, snapping, multiline text, recovery and project switching. Optional `--screenshot-dir` captures the actual UI. Requires Python Playwright, FFmpeg, Chromium and DejaVu Sans. |
| Does recovery survive launcher death? | `node studio/tests/recovery_smoke.mjs --worker "$worker"` | Actual native validation and a fresh bridge after SIGKILL; original bytes remain until explicit Save. Not a hardware power-loss test. |
| Does warm preview reduce latency without changing pixels? | Follow the [seeded worker benchmark](../studio/worker/benchmarks/README.md) and the [loopback benchmark](../studio/bridge/README.md#frame-delivery-microbenchmark). | Serial synthetic seeks, decoded RGBA parity and measured PNG publication/HTTP byte-delivery times. Separate browser decode/paint and realtime playback tests are still needed. |
| Can the optional proposal model and adapter fail safely? | `node --test studio/ai/proposal.test.mjs studio/ai/openai.test.mjs studio/bridge/ai-provider.test.mjs studio/bridge/bridge.test.mjs` | Scoped validation, stale revision, preview/apply/undo, one-shot review/consent, timeout, bounded mocked responses, sanitized errors and authenticated loopback routes. No real API calls. |
| Can the artwork transport and local asset flow fail safely? | `node --test studio/ai/artwork.test.mjs studio/bridge/artwork-provider.test.mjs` | One-shot consent; strict bounded PNG-only response; local decoder, stale draft, no-clobber and cancellation behavior. Mock HTTP only. |
| Does the artwork dialog work in the local browser? | `python3 studio/editor/tests/artwork-browser.py --chromium /usr/bin/chromium` | Build editor first; Playwright and Pillow; real Chromium with mocked bridge. Disclosure, decoded preview, compact layout, late cancellation, apply/undo. |
| Does accepted artwork render and survive an offline reopen? | `python3 studio/tests/artwork_native_e2e.py --worker "$worker" --chromium /usr/bin/chromium` | Real worker, loopback bridge, editor and injected fake transport; independent fixture pixels, original-media preservation, save/reopen and decoded three-frame export. See script help for other paths. |
| Can the optional native shell be verified? | `cargo +1.91.1 test --locked --manifest-path studio/desktop/Cargo.toml` and `node --test studio/desktop/launch.test.mjs studio/packaging/packaging.test.mjs` | Pinned native compilation/URL guard and launcher lifecycle. Follow [transport smoke and graphical checks](../studio/desktop/README.md#verification) separately. Not a native GUI or installer pass. |
| Can local staging be verified? | `node --test studio/packaging/packaging.test.mjs` | Staging, integrity and host checks; not a native installer. |
| Do native acceptance predicates reject false success? | `node --test studio/desktop/ci/acceptance.test.mjs` and `python3 -B studio/desktop/ci/window_test.py` | Media and OCR positive/negative control tests. [Native CI recipe](../studio/desktop/ci/README.md) describes the real staged export and Linux window gates; predicates alone are not those host checks. |
| Did app contracts regress? | `npm run check` | Existing reference checks; no performance claim. |
| Did an M0 adapter regress? | `npm test` | Benchmark adapter and sync fixtures (Node 24); short synthetic media. Inspect skips, not only the exit code. Use `node --test tools/benchmark/ass.test.mjs` to narrow the check. |
| Does the visual comparison detect a missing overlay? | `npm run eval` | Small FFmpeg identity and negative controls using Python 3, NumPy and Pillow; neither an end-user export nor a 900-frame timing run. |
| Does the app follow its formatter? | `npm run format:check` | Read-only Prettier check on `src`; report existing style drift separately from your patch. |

For contract or rendering changes also follow [Studio worker acceptance](../studio/tests/README.md), [native-worker benchmark checks](../experiments/native-render/README.md) and the [visual review procedure](../tools/benchmark/VISUAL_REVIEW.md) as relevant. Keep parallel runs in separate worktrees with separate output names; don't start a second fixed-port engine on the same host. Never run `npm run clean` as a doctor step: its legacy rules remove local jobs and output patterns without preview.

Local setup follows [Kuskus, pinned bootstrap revision](https://github.com/chndranndr/fuzzy-couscous/tree/ff3b1ac3019a11ec1aa1b172c67e5f7697074d5c/skills/kuskus). Its [receipt](../.harness/manifest.json) maps existing commands; ordinary work does not require fetching the skill again.
