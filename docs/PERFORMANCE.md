# Render performance

## Historical baseline

One exploratory run in the development cloud used a 4-core CPU quota, 32 GiB memory limit and no visible hardware GPU device. The workload was a synthetic 1920 × 1080 test pattern with noise audio, three timed text lines, 30 fps and 90 frames. The Remotion 4.0.459 CLI used system Chromium, concurrency 2, H.264 CRF 23 and a separate FFmpeg audio mux. The measured times exclude source generation.

| Export | Output | Elapsed |
| --- | --- | ---: |
| Remotion with waveform and bass pulse | 1080p | 61.2 s |
| Remotion with both visualizers disabled | 1080p | 39.8 s |
| Remotion with waveform and bass pulse | 720p | 41.9 s |
| System FFmpeg with ASS text fade and movement | 1080p | 3.6 s |

The 1080p effects run reached the start of frame rendering around 6.3 s. The CLI finished at 61.1 s, then the separate mux took about 0.12 s. Frame production and encoding can overlap. These logs cannot isolate the full encoding cost.

Removing both visualizers shortened this particular run by about 35%. Startup and cache state varied. The ASS run omitted the waveform, pulse and much of the styling. It shows a possible simple export path. It cannot establish a speed advantage for equivalent visuals or predict full-song duration. No Rust, Skia, MLT or GPU result has been measured here.

## M0 comparison protocol

Generate a repeatable 30-second source on a machine with FFmpeg, libx264 and AAC support. Use a separate output directory for each trial.

```sh
mkdir -p .tmp/benchmark
ffmpeg -v error -f lavfi -i testsrc2=size=1920x1080:rate=30 \
  -f lavfi -i anoisesrc=amplitude=0.04:seed=19 -t 30 \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac .tmp/benchmark/source.mp4
```

1. Generate 30 one-second cues labeled “Frame test 00” through “Frame test 29”. Use a fixed font file, canvas, timing, source and measured color settings. Record input checksums, tool versions, OS, CPU quota, RAM, GPU, encoder, preset, CRF, concurrency and git revision.
2. Compare simple caption fade and movement across all capable backends. Separately compare the same typography, vignette, background zoom, waveform and bass pulse across full renderers. Record unsupported effects. Include the existing Remotion default as a reference.
3. Run one cold process and at least three warm trials per configuration, one job at a time. Rotate order. Report cache state, individual times, warm median, peak memory and output size. Separate startup, analysis, first frame and finalization where observable.
4. Compute wall seconds / media seconds and frames / wall seconds. Verify 900 frames, correct dimensions, audio stream and sync. Compare sampled frames at cue boundaries, peak activity and the final frame. Record visual differences beside the numbers.
5. Repeat the leading candidate with a full-length input and image-plus-audio mode. On a GPU system compare hardware and software encoding without changing effects. Record any transfer or readback cost.

## Proposed decision criteria

First require no missing layers, correct text and cue boundaries, and measured A/V drift within one frame. Review side-by-side captures for font, placement and effect differences. A candidate with at least a 2× warm median improvement over equivalent Remotion output on the same CPU merits integration testing. This is a proposed threshold, not a measured result.

For the editor, measure p95 seek-to-visible-frame latency over 100 seeded seeks and dropped frames during a 30-second loop. Initial goals are under 100 ms on a warm 720p proxy and sustained 30 fps playback on the selected reference machine. Revisit targets after choosing hardware.
