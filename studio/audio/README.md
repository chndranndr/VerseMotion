# VerseMotion audio features (M1)

This Rust library analyzes a selected local audio stream once and answers preview or export queries in any order. It does not play music or encode output audio. Mux and trim the original stream, not the analysis copy. FFmpeg must be on PATH; no Rust dependencies or network access are needed.

```rust,no_run
use std::{io, path::Path};
use versemotion_audio::analyze_with_scratch;
fn main() -> io::Result<()> {
    let a = analyze_with_scratch(Path::new("media/track.wav"), Some(0),
                                 Some(Path::new("cache/audio")), Path::new("job/tmp"))?;
    let features = a.at_frame(45, 30)?; // 1.5 project seconds, not range-relative.
    assert!(features.bass >= 0. && features.bass <= 1.);
    Ok(())
}
```

- **Clock:** audio ordinal zero is the first *audio* stream. Decode rebases the container origin to project time zero, not the first audio packet. FFmpeg resamples to 48 kHz mono and fills or trims timestamp gaps (1 ms hard compensation threshold). This matters for delayed streams and dropped packets. The original is read-only.
- **Timeline:** min/max per 256 samples, including a partial final block; pairwise min/max reductions produce levels for zoomed-out views. Duration is `sample_count()/48000` seconds.
- **Bass:** positive-frequency DFT bins from 40–180 Hz (Goertzel, 2,048-sample Hann window, 512-sample hop, zero-padded boundaries). Fixed reference: 95th percentile with a −60 dBFS floor to avoid treating off-band numerical leakage as bass. No optional temporal smoothing in M1. Normalize once, interpolate between neighboring window centres, then clamp.
- **Overlay:** 128 evenly spaced points over a centered 800 ms interval, including its endpoints. Integer rational arithmetic rounds each nearest PCM sample; samples outside the source are zero. `at_time(numerator, denominator)` accepts arbitrary nonnegative rational project timestamps, including 1001/30000 multiples; denominator zero is an error.
- **Memory/disk:** raw PCM stays on disk (192 kB/second). Analysis uses a fixed sample window and 32 KiB read chunks; random queries reuse at most ~154 kB of PCM buffer. In-memory features (multilevel peaks and one bass scalar per hop) grow with source duration, not frame count. Analyze and cache may require an original-file scan or two plus scratch space. Preflight disk availability in the supervisor.
- **Cache:** a key combines full input bytes, stream ordinal, analysis settings/version and complete FFmpeg build identification via FFmpeg SHA-256. Concurrent writers stage privately and publish a complete entry by same-filesystem rename. A cache hit rechecks source content and validates feature shape, PCM length and numeric ranges; this is not an authenticated store. Partial and malformed entries are not reused. If an existing corrupt entry blocks replacement, a job can use its private fresh result without deleting unknown files. Remove that cache entry to enable future hits.
- **Cancellation:** pass an application-owned scratch parent via `analyze_with_scratch`. Kill the process group and remove the whole job directory after children stop. Keep it on the cache filesystem for atomic promotion. A cross-device miss remains private and usable. `analyze` is the simpler synchronous wrapper for callers not forcibly terminating a job. Network/playlist inputs are unsupported.

## Checks

```sh
cargo test --offline --manifest-path studio/audio/Cargo.toml
cargo test --offline --release --manifest-path studio/audio/Cargo.toml -- --ignored --nocapture
```

Fixtures are freshly generated diagnostic signals: silence, stereo cancellation, impulse, in-band and off-band; a two-stream container with a delayed start; and a short internal PTS gap. Tests also check random/repeated seeks against sequential reads, cache hits and invalidation, recoverable damage, cancellation staging and an unavailable stream.

The ignored 180-second test uses alternating diagnostic bands, not a music track. It computes 8,640,000 samples and compares every one of 5,400 reverse-ordered 30-fps frame queries against a reopened cache. On one Linux x86_64 Dot VM run with Rust 1.91.1 / FFmpeg 7.1.6 (release), cold analysis was ~0.70 s; reopened cache ~0.25 s, including the full-input fingerprint. Peak process RSS in a separate run was ~34 MiB (largest process high-water mark, not a sum for the process tree). This is an audio-only measurement, not end-to-end rendering or a hardware target.
