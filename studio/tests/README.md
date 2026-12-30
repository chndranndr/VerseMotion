# Saved-project worker acceptance tests

These are **black-box correctness checks, not a speed benchmark**. The tests execute the
worker as a subprocess in a directory containing spaces and non-ASCII text. They use a
disposable project, synthesized color swatches, and a noise click. No project media,
API credentials, model, or network connection is needed. Requires Python 3.10+ and
FFmpeg/FFprobe with PNG, FFV1, libx264, and AAC support. Run a release worker:

```sh
python3 studio/tests/m1_blackbox.py --worker /absolute/path/to/versemotion-worker
# Or generate and independently validate the source fixture, without a worker:
python3 studio/tests/m1_blackbox.py --fixtures-only "$(mktemp -d)"
```

| Check | Observable proof |
|---|---|
| First cut | Out-of-order/repeated frame seeks; opacity off/half/on; distinguishable glyphs; 30-frame [30,60) proof with first/second cue transition at output frame 15. |
| Single cue plus negative lyric offset | Only frames [9,24) show the cue; both neighboring frames are blank. |
| VFR portrait video | Unequal input presentation timestamps, correct red/white/blue/green frames, full and timed segment H.264/AAC exports, white flash aligned with the decoded click. |
| Missing media | Inspect reports missing ID; validate/export fail without publishing; relink writes a valid sibling document without altering original. |
| Local media only | Traversal, absolute path, URL and external symlink rejected. |
| Safe cancellation | Wait for a positive progress event before cancelling. Prior valid MP4 remains byte-for-byte identical; no job temporary files left; retry publishes a new verified file. |
| LRC import | Import two valid cues alongside a malformed row; inspect saved times after reopening, source document unchanged. |
| Invalid schema and ranges | Unknown version, duplicate ID and empty/reversed/out-of-bounds ranges fail without changing original or producing an MP4. |
| Rotated input and stereo | A real +90° display matrix maps a horizontal split into portrait; preview and export match at all four corners, no letterbox, stereo AAC retained. |

**Observed reference run:** Linux x86-64, Python 3.12.16, FFmpeg 7.1.6, test revision
`042ac3d`, worker SHA-256 `39d0812041c011e78befe8b97ddb1dcfd33ed2c1892242e9df645e8d333076e0`.
Nine tests passed in 16.730 s. First cut: 1920×1080, 30 frames, AAC 1.000 s. Fade
fraction 0.518; first and second cues distinguished using 534 glyph-region pixels.
VFR portrait: 270×480, 90-frame full and 12-frame excerpt; white flash at excerpt
frames 6–9, decoded click center 0.200008 s (under 0.01 ms from flash onset).
This is not a cross-machine drift guarantee. It does not measure interactive playback,
font parity with Remotion, full-song performance, Windows/macOS, or disk exhaustion.
