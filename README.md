# VerseMotion

VerseMotion is a local Remotion-powered renderer for making lyric videos from either:

- a base video plus an `.lrc` lyric file
- a still image plus an audio file plus an `.lrc` lyric file

It runs on your machine only. Uploaded inputs are stored in local job folders, Remotion renders a muted motion-typography layer, and the server muxes the original audio back into the final MP4 with Remotion's bundled FFmpeg.

## Features

- Local web UI at `http://localhost:4000`
- Video + LRC rendering
- Image + audio + LRC rendering
- One-frame preview before full render
- Kinetic typography style checkboxes
- Basic appear/hide fallback when no animation style is selected
- Audio visualizers: waveform, bars, circular, and bass pulse
- Overlay opacity control
- Lyric gap hiding for instrumental sections
- Render progress polling
- Timestamped output folders under `renders/`

## Requirements

- Node.js
- npm
- Windows is supported; the project uses Remotion's bundled Windows FFmpeg/FFprobe binaries.

Install dependencies:

```powershell
npm install
```

## Run VerseMotion

```powershell
npm run engine
```

If PowerShell blocks npm script shims, use:

```powershell
npm.cmd run engine
```

Then open:

[http://localhost:4000](http://localhost:4000)

## Using The Interface

1. Choose the source type.
2. For `Video + LRC`, upload a base video and an `.lrc` file.
3. For `Image + Audio + LRC`, upload a base image, an audio file, and an `.lrc` file.
4. Choose lyric animation styles and optional audio visualizers.
5. Adjust overlay opacity and lyric gap hiding.
6. Use `Preview frame` to render a quick still.
7. Use `Render VerseMotion video` to create the final MP4.

When rendering from image + audio, the final video duration follows the uploaded audio duration. When rendering from video, it follows the uploaded video's audio/media duration.

## LRC Notes

The parser expects standard timestamped lines:

```text
[00:12.34]Lyric text here
[00:15.20]Next lyric line
```

Trailing performance notes such as `[falsetto]` are stripped from lyric text. The line end time is inferred from the next timestamp, with the last line receiving a short fallback duration.

## Output And Local Files

Generated and local-only files are intentionally ignored by git:

- `jobs/` for uploaded inputs
- `renders/` for final MP4 outputs and preview frames
- `public/render-jobs/` for temporary Remotion-readable assets
- `.tmp/` for smoke-test outputs
- root `out-*.png` and `out-*.mp4` files
- server logs
- `.env*`, keys, certificates, and credential JSON files
- large local media samples in `public/`

The sample media file `public/I-Wanna-Be_free.mp4`, if present, is treated as a local test asset and should not be committed.

## Scripts

```powershell
npm run engine
```

Starts the local VerseMotion server.

```powershell
npm run lint
```

Runs ESLint and TypeScript checks.

```powershell
npm run test:parser
```

Runs LRC parser checks.

```powershell
npm run smoke:render
```

Renders one still frame using generated clean-clone fixtures.

```powershell
npm run smoke:image-render
```

Renders one still frame using generated image-mode fixtures.

```powershell
npm run clean
```

Removes temporary jobs, preview assets, smoke outputs, and server logs. Completed files in `renders/` are preserved.

## Project Layout

- `server.mjs` - Express server, upload handling, render orchestration, FFmpeg muxing
- `web/` - local browser interface
- `src/Composition.tsx` - Remotion lyric animation, visualizers, overlay rendering
- `src/Root.tsx` - Remotion composition registration and dynamic duration metadata
- `scripts/lrc-parser.mjs` - shared LRC parser
- `scripts/check-lrc-parser.mjs` - parser checks
- `scripts/smoke-render.mjs` - video-mode still render smoke test
- `scripts/smoke-image-render.mjs` - image-mode still render smoke test
- `scripts/clean-generated.mjs` - generated file cleanup

## Troubleshooting

If preview or render fails, check the message beside the progress bar first. The server returns upload and parser errors as JSON so the UI can show a useful error.

If the rendered video is shorter than expected, confirm you are running the latest server. Current renders probe the uploaded media duration with FFprobe instead of using only the final LRC timestamp.
