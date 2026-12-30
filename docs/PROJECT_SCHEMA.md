# Project format · draft 1

A project is UTF-8 JSON with the suffix `.versemotion.json`. Version 1 here refers to the first proposed file format for Studio 2.0. The current app stores settings presets separately.

[First cut](examples/first-cut.versemotion.json) is a three-second example with two captions. Its asset paths are placeholders. See [Testing](TESTING.md) for generating local stand-ins. This draft defines the first subset to implement, including how the example should behave.

## Fields

| Field | Meaning and constraints |
| --- | --- |
| `schemaVersion`, `title` | Integer 1 and nonempty display name. Preserve the original file when opening a newer version fails. |
| `canvas` | Positive integer pixel dimensions, even for H.264 output, and positive integer fps. First export profiles use 30 fps. |
| `durationUs` | Positive safe integer microseconds. Use the selected audio duration by default. |
| `assets[]` | Unique ID, kind (image, video or audio) and project-relative path. Reject URLs, absolute paths and traversal outside the project. Resolve symlinks before use. |
| `audioAssetId` | ID of a local audio asset or video with a usable audio stream. |
| `lyricOffsetUs` | Signed integer microseconds added to each lyric cue once. Positive delays the line. |
| `scenes[]` | Chronological, non-overlapping project intervals with stable IDs. Gaps draw black while audio continues. |
| `layers[]` | Back-to-front drawing order within a scene. The first layer draws first. Layer IDs are unique across the project. |

## Layer vocabulary

- **image / video** — a matching asset ID and fit mode (cover or contain). Center the asset in the canvas. For the first video mode use project time as source time. Require enough video for the requested range.
- **lyrics** — center coordinates in canvas pixels measured from the top left, font family and positive pixel size, opaque sRGB hex color, opacity in [0,1] and ordered cues with IDs, intervals and plain text. Display a font substitution warning if the family is unavailable.
- **bass-pulse** — centered glow with color, opacity and a bass-to-scale binding. Scale equals 1 plus normalized bass times gain.
- **waveform** — use the selected audio, stroke color, opacity and the vertical center in canvas pixels. Sample positions follow the [audio design](AUDIO_ENGINE.md).

## Timing and edits

All intervals include their start and exclude their end. Scene times are project-relative. Cue and keyframe times are scene-relative. Store times as safe integers. Apply the global offset to cue bounds before intersecting with the scene. Drop empty intersections only during evaluation. Retain the original values for undo and later offset changes.

Require strictly increasing keyframe times per property. In draft 1 interpolate opacity linearly, hold the nearest endpoint outside the key range and use the base opacity when no keys exist. Reject duplicate IDs, overlapping cues in a layer, unknown layer types, nonfinite numbers, broken references and negative or empty stored intervals with the offending field path. A valid asset reference with an absent file enters relink mode.

For the example at 30 fps, frame 3 has opacity 0.5, frame 6 has opacity 1, frame 44 shows the first cue and frame 45 shows the second. Frame 89 is the last frame. These are useful tests for both engines.

Keep API keys, machine-specific cache paths, generated code and UI selection out of the file. Save by replacing a temporary sibling after validation. Future migrations should create a recoverable copy before altering a stored version.
