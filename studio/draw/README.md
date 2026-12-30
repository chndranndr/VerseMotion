# Studio CPU drawing adapter

Preview and file export call the same `Renderer::render`. The renderer takes an
immutable core canvas and ordered `FramePlan`, the decoded image/video frames
needed at that project time (asset IDs, never paths), and the 128-sample audio
window. It has no playback clock, decoder history, or external calls. This is a
headless M1 prototype, **not** a final renderer choice or a performance result.

- Source frames arrive top-down, orientation-corrected, straight-alpha, tightly
  packed 8-bit RGBA in SDR sRGB. Convert unsupported input color metadata/transfer
  functions before this boundary. Fit uniformly, center, and sample bilinearly;
  cover crops; contain leaves prior layers visible. Do not pre-stretch media.
- CPU Skia composites source-over in an explicitly sRGB premultiplied surface,
  cleared opaque black for every evaluation. Output is therefore opaque RGBA;
  `rgb()` strips alpha in RGB order, and `png()` encodes the same pixels.
- Text uses the requested family and size at the center of the typographic line
  block. A caller can supply regular font files, in order, when creating the
  renderer; otherwise local fonts are used. Supply exactly the same font files
  to both preview and export. A substituted family is reported. Rasterization
  across different fonts, Skia builds, or OS/freetype versions need not match.
- `RenderedFrame.text_bounds` is emitted by the same draw, back-to-front, for
  active lyric cues. Each record has stable scene/layer/cue IDs, a clipped
  half-open glyph-layout rectangle in project pixels (per-line Skia metrics
  translated with the drawing baseline), and the original unclipped
  `anchor_x/y` from the layer. An anchor is **not** the glyph rectangle's
  center. No hit target for opacity quantized to zero, empty/whitespace-only
  text, an inactive cue, or an extent entirely outside the viewport.
  Metrics are continuous; hinted/anti-aliased pixel edges can differ by
  roughly one pixel. Rectangles are for selection, not per-pixel masks or
  post-composite occlusion tests. Frame index and document revision belong to
  the request/response envelope; never reuse these rectangles for another frame.
- The pinned M0 Skia binary has no ICU/HarfBuzz. This adapter supports basic
  left-to-right glyph placement for a conservative set including Latin, common
  punctuation and simple Japanese/CJK. It fails rather than silently misrender
  RTL, complex shaping, combining marks, missing glyphs, or unsupported controls.
  Full Unicode shaping, per-run font fallback, HDR and GPU rendering are not
  claimed. Multiline text uses LF or CRLF; it does not wrap at the canvas edge.
- The pulse is a centered radial alpha gradient scaled by the evaluated bass
  binding. Wave samples follow positive-up screen coordinates and occupy ±12%
  of canvas height around the configured center. Rendering order is never sorted.
- Input and surface limits: 16,777,216 pixels and 16,384 per dimension,
  64 MiB per font file, 64 KiB per caption and a 4,096 px maximum font size.
  Buffer size mismatches, nonfinite parameters, unavailable media and invalid
  samples return an error instead of yielding a partially rendered frame.

Test with the pinned Rust/Skia cache, offline:

```sh
cargo test --offline --release --locked --manifest-path studio/draw/Cargo.toml
```

Fixtures are generated RGBA pixels, silent/synthetic audio features, and the
checked-in First cut document. The CJK font smoke uses the installed Noto CJK
collection on Linux when present; other pixel tests require a regular system
sans-serif font. No media files or generated outputs are committed.
