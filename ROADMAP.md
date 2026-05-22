# VerseMotion Roadmap

VerseMotion should grow from a local render form into a practical lyric-video workstation. The guiding principle: add features that improve repeatability, sync quality, and output control before adding more visual flash.

## Product Direction

VerseMotion is a local-first tool for creating kinetic lyric videos from user-provided media and `.lrc` files.

The app should stay:

- local-first
- simple to run
- safe for personal media
- useful without cloud accounts
- focused on readable lyric videos
- feasible for a solo developer to maintain

## Phase 1 - Make It Useful

Status: implemented in the local app. Future work in this phase should focus on polish and test coverage.

Goal: solve the most common pain points: sync, output settings, and repeatable styling.

### 1. LRC Global Sync Offset

Add a control that shifts all lyric timestamps without editing the original file manually.

Checklist:

- Add offset slider/input, for example `-5.0s` to `+5.0s`
- Apply offset server-side before rendering
- Clamp shifted timestamps at `0`
- Show current offset in the UI
- Include offset in preview and final render
- Add parser/offset tests

Acceptance:

- User can fix slightly early/late lyrics before rendering.
- Preview frame reflects the offset.

### 2. Output Settings

Let users choose common render settings.

Checklist:

- Add aspect ratio options: `16:9`, `9:16`, `1:1`, `4:5`
- Add resolution options: `720p`, `1080p`, `4K`
- Add FPS options: `30`, `60`
- Add quality options: `draft`, `standard`, `high`
- Add output filename slug field
- Pass render metadata into Remotion composition
- Keep sensible defaults at `16:9`, `1080p`, `30fps`, `standard`

Acceptance:

- Render dimensions match the selected aspect ratio and resolution.
- Render dimensions and FPS match user selection.
- Output files use readable names and do not overwrite older renders.

### 3. Image Background Controls

Improve image + audio mode so static images feel intentional.

Checklist:

- Add fit mode: `cover`, `contain`
- Add background darken amount
- Add background blur amount
- Add zoom/pan intensity
- Add vignette strength
- Preview frame uses the same controls

Acceptance:

- A still image can produce a cinematic-looking lyric video without editing the image elsewhere.

### 4. Preset System

Allow users to save and reuse settings.

Checklist:

- Define preset JSON schema
- Add save preset action
- Add load preset action
- Store presets locally under `presets/`
- Include animation styles, visualizers, overlay opacity, gap hide, output settings, and background controls
- Add default presets in source control

Acceptance:

- User can render multiple videos with the same visual style without reconfiguring the form.

## Phase 2 - Make It Feel Professional

Goal: add creative direction and faster iteration.

### 5. Built-In Theme Packs

Add curated style packs that change typography, layout, colors, and animation intensity.

Initial themes:

- Clean Cinematic
- Anime Ending
- Dark Concert
- Minimal Karaoke
- Dream Pop
- Glitch Electronic

Checklist:

- Create theme config structure
- Map themes to typography, colors, vignette, visualizer defaults, and animation pool
- Add theme selector
- Keep custom controls overrideable

Acceptance:

- Switching theme visibly changes the output style while preserving readability.

### 6. Font Picker

Add a small set of reliable font stacks.

Checklist:

- Add font family selector
- Include modern sans, elegant serif, condensed bold, and CJK-friendly options
- Ensure Japanese/Korean text remains readable
- Preview frame reflects font choice

Acceptance:

- User can change typographic mood without editing code.

### 7. Preview Timeline

Improve preview from a single automatic frame to targeted frame selection.

Checklist:

- Add timestamp input or scrubber
- Add previous lyric / next lyric buttons
- Render preview frame for selected timestamp
- Show selected time and nearest lyric line

Acceptance:

- User can inspect chorus, bridge, and ending frames before full render.

### 8. Project Save / Load

Store reusable local project files.

Checklist:

- Define `.versemotion.json` project schema
- Save selected settings and file references
- Load project settings back into the UI
- Keep file paths local and transparent
- Add recent projects list

Acceptance:

- User can stop and resume work on a lyric video later.

## Phase 3 - Make It Powerful

Goal: support detailed lyric timing and batch production.

### 9. Per-Line LRC Editor

Add an editable lyric table for fine timing corrections.

Checklist:

- Display parsed lyric lines
- Edit start time and text per line
- Recalculate end times from next line
- Validate increasing timestamps
- Export adjusted `.lrc`
- Render from edited in-memory lyrics

Acceptance:

- User can fix individual lyric timing without leaving VerseMotion.

### 10. Per-Line Style Overrides

Allow intentional emphasis on important lines.

Checklist:

- Add optional style override per lyric line
- Support emphasis, size, position, and animation mode
- Keep automatic style rotation as default
- Export overrides in project file, not `.lrc`

Acceptance:

- Chorus, title lines, or key phrases can be styled differently.

### 11. Batch Render Queue

Render multiple lyric videos sequentially.

Checklist:

- Add queue data model
- Add multiple job upload support
- Show per-job status
- Render jobs one at a time
- Continue queue after individual job failure
- Save outputs under separate folders

Acceptance:

- User can queue multiple videos and leave VerseMotion running.

### 12. Preset Import / Export

Make presets shareable.

Checklist:

- Export preset JSON
- Import preset JSON
- Validate imported presets
- Show clear error for invalid preset files

Acceptance:

- Users can share VerseMotion looks without sharing media.

## Technical Maintenance

These items should be done continuously instead of waiting for a dedicated phase.

Checklist:

- Keep generated media, renders, jobs, and secrets ignored
- Keep smoke tests independent of private media
- Keep README aligned with actual app behavior
- Add focused tests for parser, timestamp transforms, preset validation, and project file validation
- Avoid turning the UI into a crowded dashboard
- Prefer small local JSON files over databases until the data model truly needs one

## Suggested Next Sprint

Build Phase 1 in this order:

1. LRC global sync offset
2. Output settings
3. Image background controls
4. Preset system

This order gives the fastest practical improvement while keeping the codebase manageable.
