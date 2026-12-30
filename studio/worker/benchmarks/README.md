# Persistent preview: 720p seeded seeks

One local Debian x86-64 VM run, release Rust/Skia 0.90.0 with FFmpeg 7.1.6. Every
mode renders the same 3-second, 1280×720, 30 fps synthetic gradient landscape,
two captions, a bass-pulse overlay and diagnostic noise. 100 serial random seeks
(seed 763, 63 distinct positions); one first frame is excluded from warm timing.
There is no completed-frame cache. Each mode runs in a separate process/session,
and no CPU isolation is assumed. [Raw samples and frame indices](seek-720p-100.json).

| Mode | First frame | Warm p50 | Warm p95 | Max warm | Median PNG |
| --- | ---: | ---: | ---: | ---: | ---: |
| One-shot, subsequent on-disk audio cache hits | 1045 ms | 715 ms | 1052 ms | 1214 ms | 585 KiB |
| Persistent, default PNG | 688 ms | 247 ms | 330 ms | 461 ms | 585 KiB |
| Persistent, fast lossless PNG | 605 ms | 27.5 ms | 33.7 ms | 85.6 ms | 716 KiB |

Median encoder time was 236 ms (default) vs 19.0 ms (fast). Fast mode gives up
~22.5% in compressed size, not image fidelity. All 101 default session PNGs
were byte-for-byte identical to independently rendered one-shot PNGs. FFmpeg
decoding each fast PNG yielded identical RGBA hashes to the one-shot reference
on all 101. The first frame includes process startup and fresh audio analysis.
Timing ends when the PNG exists and the receipt has been read. Browser fetch,
decode, paint, compositor latency, and 30 fps playback are **not** measured.
The benchmark does not test video timings, long tracks, all effects, or export.
The companion regression separately tests backwards/forwards VFR seeks, same-path
asset/explicit font replacement, late failures and cleanup.

## Reproduce

The generator optionally requires NumPy and Pillow; no additional production
dependency. The timing runner uses Python stdlib and local ffmpeg/ffprobe.

    python3 studio/worker/tests/make_preview_fixture.py /tmp/verse-fixture
    cargo build --release --locked --manifest-path studio/worker/Cargo.toml
    python3 studio/worker/tests/preview_bench.py \
      --worker studio/worker/target/release/versemotion-worker \
      --project '/tmp/verse-fixture/Signal study.versemotion.json' \
      --samples 100 --report local-seek-results.json

Tested input SHA-256: cover.png `e2756cf4119899508deae5110db28da1573f3f08ab0d75e2da7f655d96a076fb`;
track.wav `76836252a7871c4fb74a27d38b0d784e267254c3b7295fb8c688a5876aa63592`.
