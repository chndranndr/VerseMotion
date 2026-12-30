# Render engine specification

The prototype takes an immutable project revision, a resolved asset map, a frame range and an output profile. It should support a single frame, an interactive preview stream and a complete file. [Decision 001](decisions/001-render-engine.md) tracks backend selection.

## Evaluate a frame

1. For zero-based frame index `n`, sample project time at `n / fps` seconds. Compare integer products for boundaries to avoid rounding errors. A cue starting at `s` microseconds appears when `n × 1000000 >= s × fps` and disappears at the first frame meeting the same test for its end.
2. Select the scene at that time, subtract its start and evaluate the active cues, keyframes and [audio features](AUDIO_ENGINE.md). Seed any procedural effect with stored project data and frame time so seeking gives the same result as continuous playback.
3. Decode the source frame covering the project timestamp using presentation timestamps, including for variable-rate input. Apply orientation and fit. Cache decoded frames within a bounded window.
4. Draw in layer order using project coordinates. Shape text with the resolved font and record fallback choices. Use premultiplied alpha consistently. Specify the conversion from source color metadata through the working space to SDR output.
5. Send the surface to preview or feed the encoder with an explicit timestamp. Keep frame queues bounded and stop decoding when the consumer falls behind.

Render `ceil(durationUs × fps / 1000000)` frames for a full project. Never round duration up to the next whole second. For range [a,b) in frame indices, evaluate a through b−1 at their original project times. Rebase the exported timestamps to zero and trim audio to the same interval, capped at project duration.

## Profiles

| Use | Behavior |
| --- | --- |
| Interactive | Reuse the layout and reduce surface size. Skip stale requests when the user scrubs. |
| Proof | Render a selected interval with the final effects and a user-selected output profile. |
| Final | Evaluate every frame, encode H.264 in a compatible pixel format and mux AAC audio into MP4. |
| Simple lyrics experiment | Use FFmpeg and ASS only for supported text styles. List unsupported effects before offering a simplified export. |

CPU rendering is the first benchmark target. Hardware encoding and GPU effects are independent capabilities. Probe them separately. Show unsupported effects before starting. If an equivalent CPU path exists, retry a failed GPU job from the same snapshot with clear feedback.

## Job lifecycle

```text
queued → validating → analyzing → rendering → finalizing → complete
```

A job can fail or be cancelled before completion. Preflight asset access, fonts, frame bounds, encoder support, write permissions and expected disk usage. Write a temporary output in the destination directory. Verify streams and duration before replacing the requested output with explicit overwrite consent.

On cancellation, stop workers, close pipes and remove only temporary files owned by that job. Keep the prior completed export. Report a stage-specific error and allow retry. Count only completed frames in progress. Include finalization time in reported wall time.
