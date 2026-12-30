# Headless Remotion adapter

From the repository root (Node 24, locked `npm ci` dependencies, FFmpeg and FFprobe on `PATH`):

```sh
node --test tools/benchmark/remotion.test.mjs
npx --no-install remotion browser ensure
node tools/benchmark/remotion.mjs --fixture .tmp/m0/fixture.json --profile full --output .tmp/trial-01/output.mp4
```

Point `VERSEMOTION_BROWSER` at a compatible browser executable only when using a prepared installation. Otherwise the locked Remotion CLI resolves its managed headless shell. `FFMPEG` and `FFPROBE` accept executable paths, not shell strings. The output must not already exist. Render and final verification run in an owned temporary sibling; an error never publishes the partial MP4. No upload server or Windows-specific binary path is involved.

## Profiles

- `simple`: the agreed centered white caption, fixed fixture font, linear fade and entrance motion, over the source video.
- `full`: the same caption plus zoom, elliptical vignette, amber bass disk and 128-point waveform, using the immutable fixture features. It is the parity scene, **not** the production preset.
- `legacy-on`, `legacy-off`: use the existing v1 composition with pinned benchmark font, standard background, all selectable typography treatments; turn waveform and bass pulse together on or off. These visualizers use the original Remotion audio analysis, not the parity fixture. Do not compare this layout to the ASS simple scene as an equivalent export.

Profiles retain the locked CLI configuration (JPEG intermediate, default Remotion v4 color conversion), H.264/yuv420p/CRF 23/preset medium, and the fixture browser-render concurrency. Report the actual output metadata. Font shaping/rasterization and compositing can differ between browsers, libass and Skia even with identical scene inputs. Inspect representative frames, including the adjacent-cue boundary and peak activity. The verified stream duration alone does not prove A/V sync; use the flash/impulse fixture.

JSON on stdout reports the adapter's internal render/mux/verification timings; CLI progress and errors go to stderr. The runner's outer wall time also includes staging, verification and publication. Never mix definitions in a comparison. A successful bundle or a single still is not a completed export.

## Initial verification

On the Dot Linux VM at base `a942cf5`, dependency installation, TypeScript/lint, and the focused tests passed. The 320×180, 30 fps, 90-frame `bass` fixture reached **Bundling 100% / Getting composition** using the managed Chrome Headless Shell. Before rendering a frame, the pinned renderer raised `SystemError [ERR_SYSTEM_ERROR]: A system error occurred: uv_interface_addresses returned Unknown system error 1 (Unknown system error 1)` at `port-config.js:14` (`os.networkInterfaces()`). Its offthread proxy uses this path even for pre-served bundles. No MP4 or timing was reported from that attempt. Use a supported runner; do not stub networking or label compilation a benchmark pass.
