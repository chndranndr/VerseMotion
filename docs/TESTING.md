# Verification guide

## Commands supported by this checkout

From the repository root, use Node.js and npm. The reference setup was tested with Node 24. A fresh checkout needs `npm ci` to install the locked dependencies. In the prepared cloud checkout, reuse the installed dependencies. A fresh install replaces local compatibility links under `node_modules`.

```sh
npm run lint
npm run test:parser
npm run build -- --out-dir=.tmp/build
```

For the reference render checks, use the cloud helper when installed. In a fresh environment Remotion must have access to a compatible Chromium executable or its browser download.

```sh
if [ -f .tmp/cloud-browser.cjs ]; then
  export NODE_OPTIONS="--require=$PWD/.tmp/cloud-browser.cjs"
fi
npm run smoke:render
npm run smoke:image-render
npm run engine
```

The engine runs in the foreground. In another shell, check that `curl -fsS http://localhost:4000/api/presets` returns the built-in presets. Both smoke scripts use a still image and render a single PNG. To cover video decoding, upload a short test video with audio and at least two timed lines, export an MP4 and inspect both streams.

**Known reference limitations.** The current server resolves FFmpeg and FFprobe through the Windows compositor directory. The prepared Linux cloud setup links that directory to the Linux package. Confirm both executables resolve before testing uploads. A single timed line previously triggered a zero-width interpolation range in the reference renderer. Include it as a regression case in Studio.

## Prepare the Studio example

The following POSIX shell commands create disposable inputs under a fresh ignored directory. They require system FFmpeg. The example is a design fixture until the new loader exists.

```sh
mkdir -p .tmp
demo=$(mktemp -d .tmp/studio-XXXXXX)
mkdir "$demo/media"
cp docs/examples/first-cut.versemotion.json "$demo/"
ffmpeg -v error -f lavfi -i color=c=navy:s=1920x1080 -frames:v 1 "$demo/media/cover.png"
ffmpeg -v error -f lavfi -i anoisesrc=amplitude=0.04:seed=19 -t 3 -ar 48000 "$demo/media/track.wav"
printf '%s\n' "$demo"
```

## Planned release checks

| Requirement | Procedure | Expected evidence |
| --- | --- | --- |
| P1 | Import both source modes, one cue, repeated timestamps and malformed rows. | Valid lines survive. Ambiguous rows have diagnostics. No crash on one cue. |
| P2 | Use the [200 ms edit](VISUAL_EDITOR.md), then undo and change the global offset. | Caption changes at frames 45 and 51 as specified. No extra audio offset. |
| P3 | Move text, animate opacity, toggle both visualizers and undo. | Each operation restores the previous revision and visible result. |
| P4 | Seek frames 3, 6, 44, 45 and 89 in the example. Compare with sequential playback and exported frames. | Expected opacity and cue values from the [format](PROJECT_SCHEMA.md). Inspect text bounds and capture visual differences. |
| P5 | Save, rename an asset, reopen, relink and reopen again. Simulate interrupted save. | No lost edits, corrupted originals or overwritten media. |
| P6 | Export full and selected ranges in both orientations. Cancel midway, retry and test insufficient disk space. | Correct dimensions, frame count, playable sound, drift within one frame and no partial final file. |
| P7 | Disable networking before launch and repeat the complete workflow. | All local operations complete without a provider or credentials. |

For an exported file, substitute its path for `output.mp4` in the command below. Compare decoded frame count with the requested range. Use a visible flash and timestamped audio impulse to measure sync separately. Matching durations alone cannot prove sync.

```sh
ffprobe -v error -count_frames -show_entries stream=codec_name,width,height,avg_frame_rate,nb_read_frames,duration -of json output.mp4
```

Run the [benchmark protocol](PERFORMANCE.md) for renderer decisions. Use [mock AI cases](AI_INTEGRATION.md) for optional generation. Record tested revision, OS, hardware, fixture, result and any omitted checks.
