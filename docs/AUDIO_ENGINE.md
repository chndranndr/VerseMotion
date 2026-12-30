# Local audio analysis

Decode the chosen audio stream once per analysis configuration. Share derived data between the waveform, preview and export. The original stream remains the source of output audio.

## Prototype settings

| Output | Proposed calculation | Consumer |
| --- | --- | --- |
| Timeline peaks | Min/max pairs per 256 mono samples, merged into progressively larger bins | Zoomable waveform |
| Bass envelope | Hann window, 2,048 samples at 48 kHz, 512-sample hop, energy from 40–180 Hz | Bass pulse scale |
| Waveform overlay | 128 equally spaced samples over a centered 800 ms window, zero-padded at boundaries | Animated path |
| Beat candidates | Later experiment with spectral flux and peak picking | Optional snap markers |

Decode in chunks, downmix only the analysis copy and keep the source presentation timestamps. Align time zero to the same origin used by the renderer. Timestamp each FFT result at its window center. Normalize bass with a fixed per-track reference such as the 95th percentile, guard a zero reference and clamp to [0,1]. Apply smoothing once in timestamp order. Interpolate the two nearest stored values at frame time.

For the example binding a bass value of 0.5 produces scale 1.11. A silent track should yield scale 1 and a flat waveform. Avoid recomputing the history after a seek.

## Cache and resilience

Key the local cache by content fingerprint, stream index, decoder settings, analysis version and feature parameters. Moving text preserves audio analysis. Replacing a file at the same path invalidates it. Publish complete results atomically and mark partial waveform data as provisional.

Use playback audio as the preview clock. Drop stale visual frames when necessary. Export uses the project clock and waits for required analysis before drawing. Allow editing during analysis. If decode fails, identify the affected asset and offer relink or retry.

## Validation

Use a silent fixture, a timestamped impulse, a low frequency test tone and an off-band tone. Check peak positions, finite values, stronger bass for the low tone, stability after seeks and unchanged source audio. Compare analysis after a cold run and a cache hit. Log duration and peak memory for a full song.
