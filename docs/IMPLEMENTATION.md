# VerseMotion Studio implementation guide

Start with one repeatable export. Use it to decide which renderer to integrate, then build the editor around the same frame evaluation code. The [roadmap](../ROADMAP.md) tracks progress. This guide describes how to implement each milestone.

**Available today** — the 1.x app, its tests and the fixture commands below. All new module paths, interfaces and deliverables are proposals. Keep the existing app runnable throughout the comparison.

## M0 — Establish a fair comparison

### First change to implement

Add a benchmark runner under `tools/benchmark/` that drives the existing renderer without a manual upload. Its first result should be a verified MP4 and a machine-readable record of one run. Get that working before adding a Rust dependency.

Read [server.mjs](../server.mjs) for the current sequence. `buildRenderProps` resolves assets, `renderJob` invokes Remotion and FFmpeg, and [Root.tsx](../src/Root.tsx) computes frame count. Both existing smoke scripts render a still. Neither measures video export.

### Prepare inputs now

Run these commands together in a POSIX shell at the repository root. Use the installed dependencies or follow [Testing](TESTING.md) for setup. The fixture requires Node.js, FFmpeg with libx264 and AAC, and FFprobe. It uses synthetic noise and a test pattern. No external media or API key is needed.

```sh
(
  set -eu
  npm run test:parser
  mkdir -p .tmp
  trial=$(mktemp -d .tmp/m0-XXXXXX)
  echo "Fixture directory: $trial"
  ffmpeg -v error -f lavfi -i testsrc2=size=1920x1080:rate=30 \
    -f lavfi -i anoisesrc=amplitude=0.04:seed=19 -t 30 \
    -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac "$trial/source.mp4"
  ffprobe -v error -count_frames -show_streams -of json "$trial/source.mp4" > "$trial/probe.json"
  node --input-type=module - "$trial" <<'JS'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseLrc } from './scripts/lrc-parser.mjs'

const dir = process.argv[2]
const cues = Array.from({length: 30}, (_, i) => {
  const sec = String(i).padStart(2, '0')
  return `[00:${sec}.00]Frame test ${sec}`
}).join('\n') + '\n'
writeFileSync(dir + '/source.lrc', cues)
const lines = parseLrc(cues)
assert.equal(lines.length, 30)
assert.ok(lines.every((line, i) => line.start === i))
const {streams} = JSON.parse(readFileSync(dir + '/probe.json', 'utf8'))
const video = streams.find(s => s.codec_type === 'video')
assert.deepEqual([video.codec_name, video.width, video.height,
  video.avg_frame_rate, Number(video.nb_read_frames)], ['h264', 1920, 1080, '30/1', 900])
assert.ok(streams.some(s => s.codec_name === 'aac'))
const hashes = ['source.mp4', 'source.lrc'].map(name =>
  createHash('sha256').update(readFileSync(dir + '/' + name)).digest('hex') + '  ' + name)
writeFileSync(dir + '/SHA256SUMS', hashes.join('\n') + '\n')
console.log('Verified 900 video frames, AAC audio and 30 cue starts')
JS
)
```

Reuse the same generated files for every backend. Keep the printed directory for the run. The parser gives the final cue a tail. Clip that cue at the 30-second media boundary when preparing the comparison. Keep all media, frame captures and logs under ignored paths.

### Build the runner in three steps

1. **Reference adapter.** Read the fixture, select explicit styles and visualizers, and pass the same props as the server. Freeze the font file, dimensions, zoom, opacity, CRF and concurrency. Use a fresh output directory for each run. Time the entire job through mux completion using a monotonic clock. Propagate subprocess failures and reject stale or partial files.
2. **Simple caption adapter.** Render a fixed font, fade and movement with FFmpeg and ASS. Compare against an equivalent simple caption scene. Keep this result separate from the full visualizer comparison.
3. **Native prototype.** Put the experiment under `experiments/native-render/`. Record Rust, Skia and FFmpeg versions. Build in release mode before timing. Decode a frame, draw one caption on a CPU surface and inspect a PNG. Then stream frames into FFmpeg with explicit dimensions, pixel format, row stride handling and frame rate. Bound the queue, drain stderr and propagate encoder failures. Add the waveform, pulse, vignette and zoom before claiming full coverage.

For each run store the revision, fixture hashes, effect list, missing features, backend versions, hardware, cold or warm state, wall time, peak memory, output probe and measured A/V drift. Use a separate flash-and-impulse fixture for sync. Noise alone gives no clear alignment marker.

**Review** — follow the [trial schedule and thresholds](PERFORMANCE.md). Compare captures around frames 29 and 30, during peak activity and at frame 899. Report any differences in text, motion or layer order. Update [decision 001](decisions/001-render-engine.md) with the evidence. If no full renderer qualifies, keep the reference backend available and profile the slowest stage.

## M1 — Render a saved project without the editor

Implement the following units in dependency order. These are logical boundaries. They can start as modules in one worker.

| Unit | First implementation | Test before moving on |
| --- | --- | --- |
| Project loader | Parse [First cut](examples/first-cut.versemotion.json), validate the [format](PROJECT_SCHEMA.md), resolve assets relative to the document and import cues. | Round-trip the project. Report unknown versions, duplicate IDs and missing assets separately. |
| Evaluator | Turn a revision and frame index into ordered drawing commands. Use integer comparisons for cue boundaries and sample cached audio at project time. | Evaluate frames 89, 3, 45 and 44 out of order. Compare with sequential evaluation. |
| Drawing adapter | Implement the selected backend behind a common surface interface. Map text anchors, fit, opacity and layer order once. | Capture the first and second captions at the same times in preview and export. |
| Export worker | Freeze inputs, validate the range, stream video and trim audio, then verify a temporary output before publishing it. | Cancel during encoding, retry, and confirm an existing completed output survives. |

Proposed call sequence, shown as pseudocode.

```text
snapshot = validate_and_resolve(document, asset_root)
features = analyze(snapshot.audio, analysis_settings)
for frame in [first, end_exclusive)
    commands = evaluate(snapshot, features, frame)
    surface = draw(commands, output_profile)
    encoder.submit(surface, presentation_frame = frame - first)
finalize_with_audio(snapshot.audio, first, end_exclusive, snapshot.fps)
```

Generate the stand-in assets using [Testing](TESTING.md). Export frames [30,60) of First cut. Expect 30 frames, one second of audio and the second cue at output frame 15. Reopen the project and repeat with a video source. See [render timing](RENDER_ENGINE.md) for fractional durations.

## M2 — Connect the visual editor

Build the first working screen around the same project and range test. Follow the [workspace](UI_UX.md) and [editor behavior](VISUAL_EDITOR.md).

1. **Open and seek.** Load the saved project in the desktop shell. Send a revision, frame index and request ID to the preview worker. Discard stale responses. Display a single frame before adding playback.
2. **Play and loop.** Drive the playhead from the audio clock. Draw the waveform from [cached peaks](AUDIO_ENGINE.md). Let preview skip stale frames while export renders every frame. Verify range playback against the M1 proof.
3. **Edit and undo.** Select a cue from the timeline, inspector or canvas. Keep the drag provisional until release. Commit one revision and invalidate only affected previews. Move the second cue by 200 ms. It should start at frame 51, then return to 45 on undo.
4. **Recover and deliver.** Add atomic save, autosave recovery, relink, full export and progress. Edit during export and check that the running job retains its initial revision.

**Review** — complete [P1–P7](PRD.md) offline in both orientations. Record the actual playback resolution, seek latency, dropped frames and completion time for a full-length export.

## M3 — Package and verify the desktop build

Choose the target OS from the prototype results. Pin the toolchain and record exact build commands when the build exists. Inventory packaged fonts, native libraries, FFmpeg codecs, notices and runtime requirements using the [technology review](TECH_STACK.md).

Install on a clean machine without the development checkout. Disable networking, open a project from a path containing spaces and non-ASCII characters, relink a missing file, export, cancel and retry. Check that a project survives an upgrade and that the previous version can still open its original inputs. Record the installer version, hardware and [compatibility gaps](MIGRATION.md) before deciding whether to retire 1.x.

## M4 — Add opt-in AI editing

Start with a fake provider returning the [example opacity edit](AI_INTEGRATION.md). Feed accepted proposals through the M2 command history. Verify that the pulse changes from 0.20 to 0.12, undo restores 0.20 and a stale proposal cannot overwrite a newer edit.

Then connect the provider through a local service. Show outgoing data and possible charges before submission. Keep credentials outside the UI and project. Add artwork generation separately. Save approved images as local assets. Test refusal, timeout, invalid values and cancellation without automatically repeating paid requests. Reopen offline and export with the provider disconnected.

## Hand off a change

For each implementation change, record the milestone, affected requirement IDs, exact reproduction command, fixture, expected and observed results, and remaining gaps. Include a rollback step for changes to saved files or renderer selection. Update the [roadmap](../ROADMAP.md) when the corresponding exit check passes.
