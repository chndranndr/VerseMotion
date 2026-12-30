//! Raster boundary shared by preview and export. No clocks, file decoding or mutable
//! project state. A seek and a sequential render take identical frame-plan inputs.
mod skia_cpu;
pub use skia_cpu::Renderer;

use std::fmt;

/// Top-to-bottom, tightly packed, straight-alpha 8-bit sRGB RGBA **after** metadata
/// and orientation conversion by the decoder. No source can choose the destination stride.
#[derive(Debug, Clone)]
pub struct MediaFrame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Visible simple-text glyph extent, in project pixels, in the evaluated frame.
/// The half-open rectangle is clipped to the canvas. The persisted lyric-layer
/// anchor is unmodified, even when outside the canvas. Neither is a CSS rect.
#[derive(Debug, Clone, PartialEq)]
pub struct TextBounds {
    pub scene_id: String,
    pub layer_id: String,
    pub cue_id: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub anchor_x: f32,
    pub anchor_y: f32,
}

/// Opaque, top-to-bottom sRGB RGBA8888 (black canvas), independent of host byte order.
#[derive(Debug)]
pub struct RenderedFrame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub warnings: Vec<String>,
    /// Back-to-front text extents in this exact render, not a second layout pass.
    pub text_bounds: Vec<TextBounds>,
}
impl RenderedFrame {
    pub fn rgb(&self) -> Vec<u8> {
        let mut rgb = Vec::with_capacity(self.rgba.len() / 4 * 3);
        for pixel in self.rgba.chunks_exact(4) {
            rgb.extend_from_slice(&pixel[..3]);
        }
        rgb
    }
    /// Same RGBA pixels, fast lossless transport for loopback previews.
    pub fn preview_png(&self) -> Result<Vec<u8>, DrawError> {
        skia_cpu::preview_png(self)
    }
    pub fn png(&self) -> Result<Vec<u8>, DrawError> {
        skia_cpu::png(self)
    }
}

#[derive(Debug)]
pub struct DrawError(String);
impl fmt::Display for DrawError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for DrawError {}
fn err(msg: impl Into<String>) -> DrawError {
    DrawError(msg.into())
}
