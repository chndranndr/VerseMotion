//! Engine-neutral Studio v1 document. Loading never writes to disk. Drawing is a pure
//! function of an immutable snapshot, original frame index, and normalized bass.
mod assets;
pub mod lrc;
mod parse;
pub use assets::ResolvedAssets;
use serde_json::Value;
use std::{fmt, path::Path};

const US: i128 = 1_000_000;
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError {
    pub path: String,
    pub message: String,
}
impl CoreError {
    fn at(path: &str, message: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            message: message.into(),
        }
    }
}
impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}
impl std::error::Error for CoreError {}
type Result<T> = std::result::Result<T, CoreError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    Audio,
    Image,
    Video,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asset {
    pub id: String,
    pub kind: AssetKind,
    pub path: String,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    Cover,
    Contain,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub id: String,
    pub start_us: u64,
    pub end_us: u64,
    pub text: String,
}
#[derive(Debug, Clone)]
struct Scene {
    id: String,
    start: u64,
    end: u64,
    layers: Vec<Layer>,
}
#[derive(Debug, Clone)]
enum Layer {
    Media {
        asset_id: String,
        fit: Fit,
        kind: AssetKind,
    },
    Lyrics {
        id: String,
        x: f32,
        y: f32,
        font_family: String,
        font_size: f32,
        color: [u8; 3],
        opacity: f32,
        keys: Vec<(u64, f32)>,
        cues: Vec<Cue>,
    },
    BassPulse {
        color: [u8; 3],
        opacity: f32,
        keys: Vec<(u64, f32)>,
        gain: f32,
    },
    Waveform {
        color: [u8; 3],
        opacity: f32,
        keys: Vec<(u64, f32)>,
        y: f32,
    },
}
#[derive(Debug, Clone, PartialEq)]
pub enum DrawCommand {
    Image {
        asset_id: String,
        fit: Fit,
    },
    Video {
        asset_id: String,
        fit: Fit,
    },
    Lyrics {
        scene_id: String,
        layer_id: String,
        cue_id: String,
        text: String,
        x: f32,
        y: f32,
        font_family: String,
        font_size: f32,
        color: [u8; 3],
        opacity: f32,
    },
    BassPulse {
        color: [u8; 3],
        opacity: f32,
        scale: f32,
    },
    Waveform {
        color: [u8; 3],
        opacity: f32,
        y: f32,
    },
}
#[derive(Debug, Clone, PartialEq)]
pub struct FramePlan {
    pub frame: u64,
    pub commands: Vec<DrawCommand>,
}

#[derive(Debug, Clone)]
pub struct Project {
    document: Value,
    canvas: Canvas,
    duration: u64,
    audio: String,
    offset: i64,
    assets: Vec<Asset>,
    scenes: Vec<Scene>,
}
impl Project {
    pub fn from_json(json: &str) -> Result<Self> {
        let doc = serde_json::from_str(json).map_err(|e| CoreError::at("$", e.to_string()))?;
        Self::from_document(doc)
    }
    pub fn load(path: &Path) -> Result<Self> {
        let json =
            std::fs::read_to_string(path).map_err(|e| CoreError::at("project", e.to_string()))?;
        Self::from_json(&json)
    }
    /// Original document including unknown metadata. All edits create a newly validated snapshot.
    pub fn document(&self) -> &Value {
        &self.document
    }
    pub fn to_json(&self) -> String {
        self.document.to_string()
    }
    pub fn canvas(&self) -> Canvas {
        self.canvas
    }
    pub fn duration_us(&self) -> u64 {
        self.duration
    }
    pub fn audio_asset_id(&self) -> &str {
        &self.audio
    }
    pub fn assets(&self) -> &[Asset] {
        &self.assets
    }
    pub fn total_frames(&self) -> u64 {
        // Parser proves the result fits in u64.
        (u128::from(self.duration) * u128::from(self.canvas.fps)).div_ceil(US as u128) as u64
    }
    pub fn validate_range(&self, start: u64, end: u64) -> Result<()> {
        if start >= end || end > self.total_frames() {
            Err(CoreError::at(
                "range",
                "expected 0 <= start < end <= total frames",
            ))
        } else {
            Ok(())
        }
    }
    pub fn evaluate_frame(&self, frame: u64, bass: f32) -> Result<FramePlan> {
        if frame >= self.total_frames() {
            return Err(CoreError::at("frame", "outside project"));
        }
        if !(0.0..=1.0).contains(&bass) {
            return Err(CoreError::at(
                "audio.bass",
                "expected normalized finite value in [0,1]",
            ));
        }
        let t = i128::from(frame) * US;
        let fps = i128::from(self.canvas.fps);
        let mut commands = Vec::new();
        let i = self
            .scenes
            .partition_point(|s| i128::from(s.start) * fps <= t);
        if let Some(s) = i
            .checked_sub(1)
            .and_then(|i| self.scenes.get(i))
            .filter(|s| t < i128::from(s.end) * fps)
        {
            let local = t - i128::from(s.start) * fps;
            for layer in &s.layers {
                let command = match layer {
                    Layer::Media {
                        asset_id,
                        fit,
                        kind: AssetKind::Image,
                    } => DrawCommand::Image {
                        asset_id: asset_id.clone(),
                        fit: *fit,
                    },
                    Layer::Media { asset_id, fit, .. } => DrawCommand::Video {
                        asset_id: asset_id.clone(),
                        fit: *fit,
                    },
                    Layer::BassPulse {
                        color,
                        opacity,
                        gain,
                        keys,
                    } => DrawCommand::BassPulse {
                        color: *color,
                        opacity: interpolate(keys, local, fps, *opacity),
                        scale: 1. + bass * gain,
                    },
                    Layer::Waveform {
                        color,
                        opacity,
                        keys,
                        y,
                    } => DrawCommand::Waveform {
                        color: *color,
                        opacity: interpolate(keys, local, fps, *opacity),
                        y: *y,
                    },
                    Layer::Lyrics {
                        id,
                        x,
                        y,
                        font_family,
                        font_size,
                        color,
                        opacity,
                        keys,
                        cues,
                    } => {
                        // Compare in the unshifted cue clock; never mutate or double-apply offset.
                        let cue_t = local - i128::from(self.offset) * fps;
                        let i = cues.partition_point(|c| i128::from(c.start_us) * fps <= cue_t);
                        let Some(c) = i
                            .checked_sub(1)
                            .and_then(|i| cues.get(i))
                            .filter(|c| cue_t < i128::from(c.end_us) * fps)
                        else {
                            continue;
                        };
                        DrawCommand::Lyrics {
                            scene_id: s.id.clone(),
                            layer_id: id.clone(),
                            cue_id: c.id.clone(),
                            text: c.text.clone(),
                            x: *x,
                            y: *y,
                            font_family: font_family.clone(),
                            font_size: *font_size,
                            color: *color,
                            opacity: interpolate(keys, local, fps, *opacity),
                        }
                    }
                };
                commands.push(command);
            }
        }
        Ok(FramePlan { frame, commands })
    }
}
fn interpolate(keys: &[(u64, f32)], local: i128, fps: i128, base: f32) -> f32 {
    if keys.is_empty() {
        return base;
    }
    let k = keys.partition_point(|(us, _)| i128::from(*us) * fps <= local);
    if k == 0 {
        return keys[0].1;
    }
    if k == keys.len() {
        return keys[k - 1].1;
    }
    let (a, v) = keys[k - 1];
    let (b, w) = keys[k];
    let frac = (local - i128::from(a) * fps) as f64 / (i128::from(b - a) * fps) as f64;
    (f64::from(v) + (f64::from(w) - f64::from(v)) * frac) as f32
}
