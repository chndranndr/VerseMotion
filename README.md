# VerseMotion

VerseMotion is a local lyric video renderer built with Remotion. It turns your own video, image, audio, and `.lrc` lyric files into kinetic typography MP4s.

It runs on your machine, so your media stays local.

## What You Can Make

VerseMotion supports two workflows:

- `Video + LRC`: add animated lyrics on top of a base video.
- `Image + Audio + LRC`: create a lyric video from a still image and audio track.

You can adjust typography animation, visualizers, lyric font size, sync offset, aspect ratio, render quality, and image background styling before rendering.

## Install

```powershell
npm install
```

## Run

```powershell
npm run engine
```

If PowerShell blocks npm scripts, use:

```powershell
npm.cmd run engine
```

Then open:

[http://localhost:4000](http://localhost:4000)

## How To Use

1. Choose `Video + LRC` or `Image + Audio + LRC`.
2. Upload your source files.
3. Pick lyric animation styles and audio visualizers.
4. Set aspect ratio, resolution, FPS, quality, and output filename.
5. Adjust overlay opacity, lyric font size, sync offset, and lyric gap hiding.
6. If using image mode, tune image fit, darken, blur, zoom, and vignette.
7. Optionally save or load a preset.
8. Click `Preview frame` to check the look.
9. Click `Render VerseMotion video` to export the final MP4.

## LRC Format

Use standard timestamped lyric lines:

```text
[00:12.34]Lyric text here
[00:15.20]Next lyric line
```

Positive sync offset makes lyrics appear later. Negative sync offset makes lyrics appear earlier.

## Notes

Bring your own media. Do not commit copyrighted songs, videos, or generated renders unless you have the rights to share them.

Generated files such as uploads, renders, previews, logs, and local presets are ignored by git.
