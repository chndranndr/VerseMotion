# Independent decoded-frame review

This check is optional and runs **after** benchmark timing. Use only outputs rendered with the same fixture and profile. It requires Python 3.9+, NumPy, Pillow 9.1+, FFmpeg and FFprobe. No model, account or external assets are involved.

```sh
python3 tools/benchmark/compare_test.py
python3 tools/benchmark/compare.py --fixture /path/to/fixture.json \
  --profile full --reference /path/to/reference.mp4 --candidate /path/to/candidate.mp4 \
  --out /path/to/new-visual-review
```

The output directory must be new, under an existing parent. The program checks native dimensions, nominal frame rate, decoded frame count, one H.264 + one AAC stream, and fixture video/feature hashes. It samples the first lyric boundary on both sides, extremes of the fixture's bass envelope, middle, and final frames. The two JPEG contact sheets show the source, reference, candidate, and amplified absolute difference. The caption sheet crops the center before scaling. JSON records SHA-256s and unscaled RGB differences across whole frames and five spatial regions.

Inspect caption glyphs and anchor, enter/exit movement, range clipping, outline of the pulse, waveform path, corner attenuation, zoom and layer order. An exact cue-start frame is transparent under the shared fade: inspect neighboring frames as well. A low full-frame error or an equal file duration does not prove these things. ROIs overlap and numerical differences include decoder, rasterization, color and compression. The simple profile does **not** include the full-profile layers; its overlay-region numbers cannot establish effect parity. A sampled contact sheet is not proof of correct text on unsampled frames, or equivalence for every script/font.

Record the human review verdict, frame numbers, visible differences, and whether those differences leave the comparison inconclusive. Check flash/impulse export synchronization separately with the benchmark sync procedure. Do not use these measurements alone to select a renderer.
