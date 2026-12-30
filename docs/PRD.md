# Product requirements · VerseMotion Studio 2.0

**Draft for the rebuild.** The first release serves independent musicians, lyric video editors and creators adapting a track for landscape and vertical video.

## Problem

One still frame cannot tell a creator whether a lyric appears on the right beat or remains readable during motion. Waiting for a full export to check each change makes iteration expensive. Creators also need to resume edits without rebuilding the project from a list of settings.

## First project

A creator imports a still and an audio track, adds an LRC file, and scrubs to the chorus. The second line arrives early. They drag its start 200 ms later, change its type size, add a bass pulse and loop the transition. They save, reopen offline, export a short proof, then render the full MP4. They can repeat this with a video and its embedded audio.

## Release requirements

| ID | Capability | Acceptance example |
| --- | --- | --- |
| P1 | Import local media and timed text | Both source modes show duration, waveform and timestamped cues. A one-line LRC renders. Invalid lines produce actionable diagnostics. |
| P2 | Correct sync | Global offset and individual edits work independently. A 200 ms move at 30 fps changes the cue by six frames without shifting other cues. |
| P3 | Design a scene | Change text placement, size and opacity, animate at least one property, and toggle waveform and bass pulse independently. Undo restores the previous scene. |
| P4 | Inspect motion | Play, pause, scrub, step one frame and loop a range. Preview and export agree on lyric, layout and effect timing at the same frame. |
| P5 | Resume work | Reopening restores layers, timing and asset references. A missing file can be relinked without discarding edits. |
| P6 | Deliver a video | Export a range or the whole project to MP4 with H.264 and AAC. Support 720p and 1080p at 30 fps in 16:9 and 9:16. Show progress, cancellation and a recoverable failure state. |
| P7 | Work locally | P1–P6 run offline on a supported CPU-only system. No external service receives project content during those steps. |

The initial scope above is a proposal. Existing options outside it, including square and 4:5 formats, remain on the [compatibility checklist](MIGRATION.md).

## Optional creative assistance

After the local workflow ships, a creator can ask for a calmer chorus, review changes to the selected scene and keep or discard the result. Generated artwork remains replaceable. The [AI design](AI_INTEGRATION.md) describes consent, billing and offline behavior.

## Limits and open decisions

General-purpose video editing, cloud collaboration, automatic lyric transcription and arbitrary code execution fall outside the first release. Choose the first desktop OS, minimum hardware and shipping renderer after measuring the prototype. Track time to first usable preview, scrub latency, full export time and failed exports in local test runs. See [performance criteria](PERFORMANCE.md).
