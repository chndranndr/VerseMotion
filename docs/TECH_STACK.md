# Technology evaluation

The checked-in 1.x stack uses Express, React, TypeScript, Remotion and FFmpeg. The following are candidates for 2.0. There is no requirement to install all of them for the current app.

| Area | First candidate | What to prove before adoption |
| --- | --- | --- |
| Desktop | [Tauri 2](https://v2.tauri.app/) with React, TypeScript and Vite | File picker, playback, keyboard focus and native preview embedding on the first target OS. |
| Interface | Accessible React controls, CSS, Canvas 2D timeline | Test long waveforms, high DPI, keyboard use and many clips before adding a canvas library. |
| Project core | Rust, Serde, local JSON | Round-trip the sample, reject incompatible versions and share the evaluator with a headless worker. |
| Video and audio I/O | [FFmpeg](https://ffmpeg.org/) and FFprobe | Decode both input modes, trim accurately and deliver H.264/AAC on CPU. Check actual build flags and codec availability. |
| Text and shapes | [Skia](https://skia.org/) via [rust-skia](https://github.com/rust-skia/rust-skia) | CPU performance, reproducible fonts, shaping, blur quality, build size and packaged binaries. |
| Audio | FFmpeg PCM decode and [RustFFT](https://github.com/ejmahler/RustFFT) | Stable time alignment, bounded memory, seek and cache behavior. |
| GPU effects | [wgpu](https://wgpu.rs/) and WGSL | Demonstrate a material gain after texture transfers, including driver fallback and device loss. |
| AI | [OpenAI SDK](https://github.com/openai/openai-node) in an optional local service | Avoid shipping credentials in frontend code. Measure service startup and packaging overhead. |

## Alternatives worth testing only when needed

- [MLT](https://www.mltframework.org/) offers tracks, transitions and video filters. Evaluate it if editing many overlapping media clips becomes central. [GStreamer Editing Services](https://gstreamer.freedesktop.org/documentation/gst-editing-services/) is another candidate for complex playback.
- [Vello](https://github.com/linebender/vello) is a Rust alternative for GPU vector drawing. [libpag](https://github.com/Tencent/libpag) is relevant for imported motion templates.
- PixiJS, Konva and Three.js could support interaction or effect prototypes. A browser-only effect needs a defined export path before it appears in a shippable project.
- Keep Codex CLI as a development option for authoring reviewed effects. A desktop user should be able to export without a coding agent.

## Distribution review

For every packaged binary record its version, source, target platform, enabled codecs and plugins, notices, license obligations and update path. Inspect actual FFmpeg configuration and font redistribution rights. Review the repository [license](../LICENSE) separately. Open source components can have different distribution terms depending on build options.
