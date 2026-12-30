# M0 native CPU experiment

This is a **benchmark adapter**, not the Studio renderer or project loader.
It uses Rust, `skia-safe` 0.90.0 CPU raster surfaces, and system FFmpeg.
No GPU, browser, paid service, source media or fonts are bundled. Dependencies
are fixed by `Cargo.lock`. Tested with Rust 1.91.1 and Linux x86_64. Linux
needs a C++ linker and development libraries for FreeType and Fontconfig;
an initial build also needs Cargo and rust-skia's release artifacts. Build
and test before starting timed trials:

```sh
cargo build --release --locked --manifest-path experiments/native-render/Cargo.toml
cargo test --release --locked --manifest-path experiments/native-render/Cargo.toml
node --test tools/benchmark/native.test.mjs
node tools/benchmark/native.mjs --fixture .tmp/m0/fixture.json \
  --profile full --output .tmp/trial-01/native.mp4
```

Use a fixture from the common M0 runner and a **new output name**. The wrapper
also supports `simple`. With a non-default Cargo target directory set
`VERSEMOTION_NATIVE_BIN` to the absolute release binary path.
`FFMPEG` and `FFPROBE` override tools on PATH.

**What is measured.** The worker decodes a fixed-rate source to tightly packed
opaque RGBA rows, uses the fixture TTF to draw centered fading/moving ASCII
captions, and streams the CPU surface to a separate FFmpeg encoder. Full mode
also applies centered bilinear 1.04x zoom, a cached elliptical vignette, amber
bass disk and 128-point waveform. Features are provided by the common audio
analysis; no skipped effects or remote model calls. Frame queues are OS pipes,
not a frame-per-video array. FFmpeg stderr is inherited and both processes are
checked and reaped on failure. Output is H.264 CRF 23 (canonical fixture),
medium, yuv420p and 128 kbps 48 kHz AAC. Raw rows, features and process time
are not full-song performance estimates. Parent runner measurements including
verification may include a complete FFprobe frame decode.

**What this does not prove.** Basic Skia text drawing is not HarfBuzz shaping,
browser kerning parity, arbitrary Unicode layout or CJK font fallback. The M0
fixture intentionally uses simple ASCII. Unsupported styles/geometry are
rejected rather than approximated silently. VFR, HDR/color management,
interactive preview, range export, project editing and packaged installers are
not part of this prototype. Browser interpolation, color conversion, AAC priming,
hinting and AA may differ. Compare actual decoded frames and the independent
flash/impulse sync outputs before deciding on adoption. Validate matching
source dimensions/fps/streams in fixture generation and the shared runner.
A verified temporary sibling is published by hard link; a filesystem without
hard-link support fails without overwriting a prior result.
