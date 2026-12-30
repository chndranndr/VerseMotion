# Canvas and timeline behavior

The [workspace](UI_UX.md) shows several views of one project. Selecting a layer highlights the matching timeline row and inspector fields. Selecting a cue also seeks to its first visible frame.

## Canvas

1. Convert pointer coordinates through the inverse pan, zoom and fit transform. Store positions in project pixels.
2. Hit-test visible, unlocked objects from front to back. Use the renderer's glyph bounds for text. Let users select obscured layers from the track list.
3. During a drag, show guides at edges and center. Offer a modifier to bypass snapping. Commit one command on release, revert on Escape.
4. Keep the original text anchor when wrapping. Warn about clipping and allow the creator to adjust size or line breaks.

Preview at reduced resolution by scaling the composed layout. Reflowing text at proxy size would make line breaks change during export.

## Timeline

| Action | Result |
| --- | --- |
| Scrub | Pause playback and request the latest frame. Ignore older pending preview results. |
| Drag a cue edge | Change one boundary, constrained by neighbors and a minimum visible frame. Show the actual offset. |
| Drag a cue body | Move both boundaries together without changing duration. Clamp at adjacent cues and scene limits. |
| Adjust sync | Change the project offset. Keep the original cue times intact. |
| Add a key | Evaluate the selected property at the playhead. Replace a key at the same time, otherwise insert in order. |
| Change layer order | Update both track order and draw order. The top visible track draws last. |
| Select a range | Snap to frame boundaries. Loop playback or export the same half-open interval. |

Use integer project time for storage. Map the playhead to a frame index with the [render timing rules](RENDER_ENGINE.md). Keep precision for imported subframe timestamps. For a line that starts between frames, the next frame is its first visible frame.

## Worked edit

In [First cut](examples/first-cut.versemotion.json), drag the left edge of the second cue from 1.5 s to 1.7 s. Frames 45 through 50 should now show no lyric. Frame 51 starts the second cue. Undo restores the cue at frame 45. The audio position and the first cue never move.

Use the same undo history for canvas edits, inspector changes and accepted [AI proposals](AI_INTEGRATION.md). Selection, zoom and playback are workspace state. Keep them outside project undo.

Multi-select, grouping, custom easing curves and a node editor can follow once these single-layer operations are reliable.
