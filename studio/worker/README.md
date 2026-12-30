# Studio worker · headless M1

Build offline after dependencies have been cached (see the native setup in the repo's
testing guide). The CLI uses the sibling core, audio and draw crates, Skia CPU, system
FFmpeg/FFprobe (libx264 + AAC) and local fonts. No account or network at runtime.
M0's fixture-only executable remains independent.

    cargo build --release --locked --manifest-path studio/worker/Cargo.toml
    cargo test --release --locked --manifest-path studio/worker/Cargo.toml

Use the synthetic inputs described in docs/TESTING.md. Example with the executable on PATH:

    versemotion-worker inspect --project first-cut.versemotion.json
    versemotion-worker validate --project first-cut.versemotion.json
    versemotion-worker frame --project first-cut.versemotion.json --frame 45 --output seek.png
    versemotion-worker export --project first-cut.versemotion.json --start-frame 30 --end-frame 60 --output proof.mp4
    versemotion-worker export --project first-cut.versemotion.json --output full.mp4
    versemotion-worker relink --project first-cut.versemotion.json --asset cover --path media/new.png --output relinked.versemotion.json
    versemotion-worker import-lrc --project first-cut.versemotion.json --layer captions --lrc edits.lrc --output edited.versemotion.json

Inspect returns JSON containing the document, dimensions, frame count and separate
available/missing asset maps. Validate rejects missing files; unsafe references and
malformed documents fail with field diagnostics. Media decodability is checked
during rendering, not claimed by validate. Project edits are saved alongside the
original to preserve relative references. Pass --overwrite to explicitly replace an
existing file. Rendering refuses to overwrite source media/project; existing symlinks
and non-regular files are never overwritten. No-clobber publication requires a
destination filesystem with hard-link support and fails closed if it is unavailable.

## Job contract

* Render commands read the project once and freeze regular asset bytes into a private
  job directory beside the destination. Changing the project or source media while
  an export is rendering cannot change its frames. Copies cost disk space and time;
  each unique filename is copied once per job, including before a standalone seek.
* Frame and video share the same project evaluator, audio features, ordered drawing
  commands and Skia surface. A single frame is a verified PNG. Range [a,b) is at
  original project times but muxed from zero; omitted start/end mean 0/totalFrames.
  Original audio channels are kept through sample-accurate trimming at 48 kHz and
  AAC encoding. A fractional last video frame may extend to its frame boundary;
  audio ends at the (shorter) project duration. This is not a stream-copy MP4.
* Visual input is decoded into straight RGBA8. FFmpeg applies display rotation,
  source pixel aspect ratio and YUV matrix/range conversion; untagged SDR is
  interpreted in the sRGB working space. Cover/contain and compositing are drawn
  once in Skia. Output is limited-range BT.709-matrix yuv420p with sRGB transfer,
  BT.709 primaries. This is an SDR worker, not an HDR or ICC color-management pass.
* A video stream is sampled by presentation timestamps, not by its nominal fps.
  FFmpeg's fps filter rounds each source PTS up to the next project clock tick:
  the source frame displayed at n/fps is the latest one which has begun by then.
  Seek replays the decoder forward to the first requested tick (correct, not instant).
  Coverage gaps before the visual stream or after EOF are errors. At most four active
  video inputs, 12 active media IDs and 256 MiB of decoded layer RGBA are supported.
* --font FILE freezes a chosen local font; fallback warnings are collected in the
  completion receipt. --cache-dir DIR enables shared, content-keyed audio analysis;
  use an application-owned directory. Cancellation or failure removes job-local
  staging. A previously published *complete* shared cache entry remains reusable.
* stderr is newline-delimited JSON: validating, analyzing, rendering
  (completedFrames / totalFrames), finalizing, then a verified success JSON on
  stdout with startFrame/endFrame, frames, audioSamples, warnings, probe and wallMs.
  Frame progress counts submitted complete frame payloads; only the success receipt
  means encoding, probing and atomic publication finished.
* Create the path passed to --cancel-file FILE during a running job to cancel
  (exit 130), or SIGINT/SIGTERM on Unix. Keep that marker absent for retries.
  The Linux supervisor can kill the isolated render+FFmpeg process group even when
  blocked on a media pipe. Non-Unix process-tree termination is not certified.
  An abrupt kill of the supervisor itself or a machine power loss can leave a
  private staging directory; no half-rendered destination file is published.

## Timeline waveform

    versemotion-worker analyze --project first-cut.versemotion.json --cache-dir .tmp/studio-cache

Prints `{stage:"complete",durationUs,projectDurationUs,sampleRate:48000,peaks,analysisCacheHit,wallMs}`.
The 1–512 peak magnitudes are finite numbers in [0,1] evenly distributed over
the project duration, not over the original audio file duration. Derive each
magnitude from the min/max pair pyramid (base bins span 256 samples, about
5.34ms), preserving brief peaks and leaving time after the audio ends as zero.
These are display summaries, not waveform overlay samples. The original
audio remains unchanged; no paths or original audio samples appear in success
JSON. Missing non-audio assets do not prevent waveform analysis. The selected
audio is frozen into a private scratch directory and uses the same content-keyed
cache as rendering. Pass --cancel-file to cancel as for rendering; the supervisor
owns scratch cleanup.

`import-lrc` also returns a `diagnostics` array of human-readable line-numbered
messages. Valid rows in a mixed file survive; malformed rows are reported and
omitted. Duplicate/conflicting timestamps, out-of-duration cues and files without
any usable timed line fail without producing a replacement document.

## Create a saved project from local media

    versemotion-worker new --output demo.versemotion.json --title "Demo" --image media/cover.png --audio media/track.wav --lrc media/timing.lrc
    versemotion-worker new --output clip.versemotion.json --title "Video" --video media/clip.mp4 --width 1080 --height 1920 --fps 30

The output directory must already exist; media and optional LRC paths are
project-relative and confined to that directory, including symlink resolution.
The command never copies, modifies, or removes inputs and never overwrites
another project. It checks for a real still or video stream and a decodable
selected audio stream. Duration comes from streamed 48 kHz decoded audio,
bounded by its declared playback end when available (avoids AAC tail padding).
There must be at least one project frame and the video must cover its last
project tick. Orientation and square-pixel media dimensions are determined by
the same decoder used by rendering. A single scene contains the visual layer
and a centered, lower caption layer, empty if no LRC was supplied. Valid timed
lines and any recoverable LRC diagnostics are returned. Width/height default
to 1920x1080, fps to 30; all use the CPU profile limits. Success JSON includes
document, durationUs, sourceWidth, sourceHeight and diagnostics. Optional
--cancel-file stops expensive input probing.

## Persistent local preview

The loopback bridge can start `preview-session --project-root DIR --output-dir PRIVATE_DIR [--font FILE]`.
This is **trusted stdio only**: no listener or shell. Write one newline-delimited JSON
request with numeric `requestId`, `revision`, `frame`, `project` (absolute immutable
document directly in the approved project directory), and `output` (new absolute PNG
directly in the distinct private output directory). Read one line containing matching
IDs and `ok`; failures publish nothing and a valid next request can recover. The caller
discards stale IDs and owns/limits the published PNGs. Close stdin to cleanly exit;
the bridge should own the process group and session-private directory for timeout
or crash cleanup. No command other than the preview verb changes its contract.

Every request evaluates its original document/time. Frozen content is SHA-256 keyed;
Unix inode/ctime/mtime/size skip rehashing unchanged files, other systems conservatively
recheck bytes. The private cache retains at most one validated audio analysis (≤30 min),
one explicit font, 12 active visual layers, 256 MiB of decoded layer buffers and
512 MiB of active frozen input. Video seeks start at the correct presentation
timestamp via the same VFR-capable decoder as the one-shot worker and **may be slow**.
Unknown-duration or over-budget media must use the existing one-shot path instead.
No speed guarantee applies to cold starts, video decodes, export or browser paint.

Test offline: `VERSEMOTION_WORKER=/absolute/path/to/versemotion-worker python3 studio/worker/tests/preview_session.py`.

Add `--fast-preview` to the persistent worker (also supported by standalone `frame`)
for lossless PNG Sub-filter/level-1 compression: the **decoded RGBA is identical**,
not the encoded bytes. Ordinary still encoding and MP4 encoder settings are unchanged.
Successful session receipts also expose ordered renderer `textBounds`, `pngMs`,
`pngBytes`, `audioCacheHit` and `staticCacheHits`. Per-source budgets are enforced
against actual capped decoder output, not only media duration headers. The bridge
should present a one-shot option explicitly on unusual or over-budget sources.

Benchmark all modes with the same random seeks and decoded-pixel comparisons:

    python3 studio/worker/tests/preview_bench.py --worker /path/to/worker --project /path/to/fixture.json --samples 100 --report seeks.json

Starts a fresh process for each one-shot with a primed on-disk audio cache, then
an isolated persistent process per encoding mode. Reported warm p50/p95 exclude
the first request and include stdio and PNG publication, not browser fetch/decode/paint.
