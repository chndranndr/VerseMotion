# Studio workspace

Design for a desktop creator who wants to check timing while editing. Keep the canvas and the active line visible during playback, scrubbing and inspector edits.

## First launch

Offer **New project**, **Open project** and recent local files. A new project accepts video with embedded audio or an image with a separate track. Show the detected duration, aspect ratio and audio stream before asking for lyrics. Allow users to add LRC later. For silent video, explain that an audio track is required and offer to select one.

## Editing layout

```text
Project name · Saved          Undo  Redo         Canvas size    Export
┌──────────────┬───────────────────────────────┬─────────────────────┐
│ Media        │      Fit   100%   Guides      │ Selected caption    │
│ Lyrics       │                               │                     │
│ Scenes       │        Preview canvas         │ Text and font       │
│ Effects      │                               │ Position            │
│ AI (opt in)  │                               │ Opacity   ◇         │
│              │  Loop   Back  Play  Next      │ Audio binding       │
├──────────────┴───────────────────────────────┴─────────────────────┤
│ Timecode          Ruler and range handles                         │
│ Captions          [ First frame       ][ Second cue             ] │
│ Pulse             [                                             ] │
│ Background        [                                             ] │
│ Audio             Waveform and markers                            │
└───────────────────────────────────────────────────────────────────┘
```

Start with a neutral charcoal workspace and a violet selection accent. Use tabular digits for timecode. Keep media thumbnails in their original colors. Distinguish selection, focus and errors with outlines, icons and text. Aim for WCAG AA contrast on controls. Keep the exported frame free of guides and selection outlines.

- **Left panel** — switch between media, cue list, scenes and effects without losing the playhead. AI opens a scoped proposal panel on request.
- **Center** — fit the full composition by default. Show proxy resolution and dropped preview frames. Double-click a caption to edit it inline.
- **Inspector** — show properties for the current selection. A labeled diamond adds or removes a keyframe. Numeric inputs provide an alternative to dragging.
- **Timeline** — show the active line, waveform and loop region. Resizable panels collapse into drawers on narrow windows. Preserve playback controls and the time ruler.

## States that need designs

| Situation | Feedback and recovery |
| --- | --- |
| Analyzing a long track | Show progress. Allow caption editing while the waveform fills in. |
| Project has missing assets | Show placeholders, list affected scenes and offer Relink. Block exports that rely on those files. |
| Preview cannot keep up | Offer lower preview resolution. Preserve project resolution and audio timing. |
| Export is running | Display range, destination, progress and Cancel. Label subsequent edits as outside this export. |
| Output exists or disk is full | Offer a new name or destination. Preserve the last complete file. |
| AI is unavailable | Keep local controls usable. Retain the prompt for a deliberate retry. |

Space toggles playback, arrow keys step frames and Ctrl/Cmd+Z undoes an edit. While typing text, let the input own those keys. Escape cancels a drag or closes the active dialog. Restore keyboard focus to the invoking control.

See [editor behavior](VISUAL_EDITOR.md) for precise edit rules.
