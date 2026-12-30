# Moving from the reference app to Studio

The product plan starts fresh. The current renderer remains a comparison target while the proposed replacement is evaluated. The 1.x settings files contain no complete timeline or media library.

## Compatibility checklist

| Existing input or behavior | Proposed treatment |
| --- | --- |
| Video + LRC | Create a background video layer and use its audio stream. Flag missing audio. |
| Image + audio + LRC | Create image and audio references. Derive duration from the track. |
| LRC timestamps and global offset | Convert seconds to integer microseconds once. Keep cue timing and offset separate. Test negative offsets and one-line files. |
| Preset JSON | Import recognized fields into a new project after preview. A preset alone cannot restore media or timing. |
| Font scale, opacity, vignette, zoom, blur and style choices | Compare values and units explicitly. List unmapped or approximated effects before saving. |
| Waveform and bass pulse | Compare timing and amplitude at fixed frames. Preserve unsupported visualizer choices in the original preset. |
| 1:1, 4:5, 4K and 60 fps | Track separately until each profile passes playback, layout and export checks. Do not silently downscale. |
| Earlier MP4s and user assets | Leave originals untouched. Offer import as media when supported. |

## Rollout

1. Capture reference fixtures from both source modes and the built-in presets. Include a one-line case as a known failure until verified.
2. Develop the new evaluator and exporter behind an explicit entry point. Store generated projects and outputs separately. Never overwrite a preset during conversion.
3. Compare representative frames and full exports. Show a migration summary of exact, approximate and unavailable features. Save converted projects to a new path.
4. Test unplugged media, reopen, cancel, interrupted writes and retry on a clean installation. Keep the prior version and inputs available for rollback.
5. Retire the old path only after [decision 001](decisions/001-render-engine.md) is resolved, required capabilities pass, missing features are documented and a usable fallback is recorded.

If a conversion fails, preserve the source files and show the field or asset that failed. Users can continue with the reference app while a converted copy is repaired.
