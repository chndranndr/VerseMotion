# Studio core (M1)

Load a v1 project, inspect local assets, produce immutable revisions and evaluate frames. This crate never fetches media, opens a codec, runs project code or writes a project. Preview and export must pass **original project frame indexes**, normalized cached bass at that frame and the same revision. A frame's ordered commands draw over black. The waveform adapter samples the selected track at the same frame, and video uses project time. Color is unpremultiplied sRGB bytes plus a separate opacity.

- `Project::load(path)` or `from_json` validates types, ID references, layer vocabulary and timing; errors include JSON field paths. Positive odd canvas dimensions can be previewed; the H.264 output profile must validate even output dimensions. Unknown object metadata is preserved but not executed. Unknown schema versions, layer types, animation properties, explicit media opacity and unsupported pulse bindings fail rather than masquerading as supported effects. No automatic migration or formatting-preserving save.
- `resolve_assets(project_directory)` returns local available and missing paths separately; unsafe paths or directories are errors. Even an absent file underneath an escaping symlink is rejected. `relink(id, new_relative_path, project_directory)` returns a new validated revision. Media streams and source duration must still be probed by the worker. These checks assume a local directory that is not adversarially changed between checking and opening files.
- `import_lrc(layer_id, source)` replaces only that layer's cues. Times are relative to the layer's scene; the final line lasts to the end of the scene. Multiple timestamps per line, decimal seconds up to milliseconds and descriptive metadata are supported. Strict imports reject malformed lines. `import_lrc_with_diagnostics` retains valid timed lines and returns line-numbered diagnostics for skipped malformed rows. Both reject ambiguous duplicate timestamps, timestamps beyond the scene, unsupported offset directives, and files without any valid timed lyrics. Original project remains unchanged; only an explicit save can publish the returned revision.
- `total_frames()`, `validate_range(first, end_exclusive)`, `evaluate_frame(n, bass)` use integer comparisons. Gaps have zero commands; the renderer supplies a black clear. The `waveform` schema names its vertical pixel center `y`. Lyrics, pulse and waveform layers accept opacity keyframes. Media fit is cover or contain; media is opaque in v1.

Reproduce offline once locked crates are cached:

```sh
cargo test --locked --offline --manifest-path studio/core/Cargo.toml
```

Tests use the canonical First cut JSON and disposable local files. They cover range and cue boundaries, signed offsets, seek determinism, fractional duration, black gaps, asset relinking, symlink confinement and single-line LRC. They make no claim about media decode, audio sync, frame rate or renderer selection.
