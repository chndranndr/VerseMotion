use super::*;
use std::collections::{HashMap, HashSet};

/// Path-aware readers avoid a generic "untagged enum did not match" on nested layers.
struct Node<'a> {
    v: &'a Value,
    p: String,
}
impl<'a> Node<'a> {
    fn err(&self, msg: impl Into<String>) -> CoreError {
        CoreError::at(&self.p, msg)
    }
    fn field(&self, k: &str) -> Result<Node<'a>> {
        let p = format!("{}.{}", self.p, k);
        let v = self
            .v
            .get(k)
            .ok_or_else(|| CoreError::at(&p, "missing required field"))?;
        Ok(Node { v, p })
    }
    fn list(&self) -> Result<impl Iterator<Item = Node<'a>>> {
        let p = self.p.clone();
        let a = self
            .v
            .as_array()
            .ok_or_else(|| self.err("expected array"))?;
        Ok(a.iter().enumerate().map(move |(i, v)| Node {
            v,
            p: format!("{p}[{i}]"),
        }))
    }
    fn string(&self) -> Result<&'a str> {
        self.v
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| self.err("expected nonempty string"))
    }
    fn us(&self) -> Result<u64> {
        self.v
            .as_u64()
            .filter(|i| *i <= MAX_SAFE)
            .ok_or_else(|| self.err("expected nonnegative safe integer"))
    }
    fn uint(&self) -> Result<u32> {
        self.us()?
            .try_into()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| self.err("expected positive 32-bit integer"))
    }
    fn num(&self) -> Result<f32> {
        self.v
            .as_f64()
            .map(|n| n as f32)
            .filter(|n| n.is_finite())
            .ok_or_else(|| self.err("expected finite renderable number"))
    }
    fn unit(&self) -> Result<f32> {
        // Check before conversion to f32 so a value just outside [0,1] never rounds into it.
        let n = self
            .v
            .as_f64()
            .filter(|n| (0.0..=1.0).contains(n))
            .ok_or_else(|| self.err("expected opacity in [0,1]"))?;
        Ok(n as f32)
    }
    fn color(&self) -> Result<[u8; 3]> {
        let s = self.string()?.as_bytes();
        if s.len() != 7 || s[0] != b'#' || !s[1..].iter().all(u8::is_ascii_hexdigit) {
            return Err(self.err("expected #RRGGBB"));
        }
        let val = |i| u8::from_str_radix(std::str::from_utf8(&s[i..i + 2]).unwrap(), 16).unwrap();
        Ok([val(1), val(3), val(5)])
    }
    fn opacity_keys(&self) -> Result<Vec<(u64, f32)>> {
        let mut keys = Vec::new();
        if self.v.get("keyframes").is_some() {
            for k in self.field("keyframes")?.list()? {
                let prop = k.field("property")?;
                if prop.string()? != "opacity" {
                    return Err(prop.err("only opacity is supported"));
                }
                let t = k.field("timeUs")?;
                let us = t.us()?;
                if keys.last().is_some_and(|(last, _)| *last >= us) {
                    return Err(t.err("keyframe times must strictly increase"));
                }
                keys.push((us, k.field("value")?.unit()?));
            }
        }
        Ok(keys)
    }
    fn id(&self, set: &mut HashSet<String>) -> Result<String> {
        let n = self.field("id")?;
        let id = n.string()?.to_string();
        if !set.insert(id.clone()) {
            return Err(n.err(format!("duplicate id: {id}")));
        }
        Ok(id)
    }
    fn interval(&self) -> Result<(u64, u64)> {
        let a = self.field("startUs")?.us()?;
        let n = self.field("endUs")?;
        let b = n.us()?;
        if b <= a {
            return Err(n.err("must be greater than startUs"));
        }
        Ok((a, b))
    }
}
impl Project {
    pub fn from_document(document: Value) -> Result<Self> {
        let n = Node {
            v: &document,
            p: "$".into(),
        };
        let ver = n.field("schemaVersion")?;
        if ver.v.as_u64() != Some(1) {
            return Err(ver.err("unsupported schema version; original file unchanged"));
        }
        n.field("title")?.string()?;
        let c = n.field("canvas")?;
        let canvas = Canvas {
            width: c.field("width")?.uint()?,
            height: c.field("height")?.uint()?,
            fps: c.field("fps")?.uint()?,
        };
        let d = n.field("durationUs")?;
        let duration = d.us()?;
        if duration == 0 {
            return Err(d.err("must be positive"));
        }
        if (u128::from(duration) * u128::from(canvas.fps)).div_ceil(US as u128)
            > u128::from(u64::MAX)
        {
            return Err(d.err("frame count exceeds u64"));
        }
        let o = n.field("lyricOffsetUs")?;
        let offset =
            o.v.as_i64()
                .filter(|v| v.unsigned_abs() <= MAX_SAFE)
                .ok_or_else(|| o.err("expected signed safe integer"))?;
        let mut ids = HashSet::new();
        let mut assets = Vec::new();
        let mut kinds = HashMap::new();
        for a in n.field("assets")?.list()? {
            let id = a.id(&mut ids)?;
            let k = a.field("kind")?;
            let kind = match k.string()? {
                "image" => AssetKind::Image,
                "audio" => AssetKind::Audio,
                "video" => AssetKind::Video,
                _ => return Err(k.err("unknown asset kind")),
            };
            let p = a.field("path")?;
            let path = p.string()?;
            assets::validate_relative(path, &p.p)?;
            kinds.insert(id.clone(), kind);
            assets.push(Asset {
                id,
                kind,
                path: path.to_owned(),
            });
        }
        let a = n.field("audioAssetId")?;
        let audio = a.string()?.to_owned();
        if !matches!(kinds.get(&audio), Some(AssetKind::Audio | AssetKind::Video)) {
            return Err(a.err("must reference an existing audio or video asset"));
        }
        let mut scenes = Vec::new();
        let mut last_end = 0;
        let mut scene_ids = HashSet::new();
        let mut layer_ids = HashSet::new();
        let mut cue_ids = HashSet::new();
        for s in n.field("scenes")?.list()? {
            let id = s.id(&mut scene_ids)?;
            let (start, end) = s.interval()?;
            if start < last_end {
                return Err(s
                    .field("startUs")?
                    .err("scenes overlap or are not chronological"));
            }
            if end > duration {
                return Err(s.field("endUs")?.err("scene ends outside project"));
            }
            last_end = end;
            let mut layers = Vec::new();
            for l in s.field("layers")?.list()? {
                let layer_id = l.id(&mut layer_ids)?;
                let ty = l.field("type")?;
                let layer_kind = ty.string()?;
                if matches!(layer_kind, "image" | "video")
                    && (l.v.get("keyframes").is_some() || l.v.get("opacity").is_some())
                {
                    return Err(l
                        .field(if l.v.get("keyframes").is_some() {
                            "keyframes"
                        } else {
                            "opacity"
                        })?
                        .err("media opacity is not supported in v1"));
                }
                let layer = match layer_kind {
                    "image" | "video" => {
                        let kind = if layer_kind == "image" {
                            AssetKind::Image
                        } else {
                            AssetKind::Video
                        };
                        let r = l.field("assetId")?;
                        let asset_id = r.string()?;
                        if kinds.get(asset_id) != Some(&kind) {
                            return Err(r.err(format!("expected {layer_kind} asset")));
                        }
                        let f = l.field("fit")?;
                        let fit = match f.string()? {
                            "cover" => Fit::Cover,
                            "contain" => Fit::Contain,
                            _ => return Err(f.err("expected cover or contain")),
                        };
                        Layer::Media {
                            asset_id: asset_id.to_owned(),
                            fit,
                            kind,
                        }
                    }
                    "lyrics" => {
                        let font = l.field("fontSize")?;
                        let font_size = font.num()?;
                        if font_size <= 0. {
                            return Err(font.err("must be positive"));
                        }
                        let mut cues = Vec::new();
                        let mut prev = 0;
                        for q in l.field("cues")?.list()? {
                            let id = q.id(&mut cue_ids)?;
                            let (start_us, end_us) = q.interval()?;
                            if start_us < prev {
                                return Err(q
                                    .field("startUs")?
                                    .err("cues overlap or are not chronological"));
                            }
                            prev = end_us;
                            cues.push(Cue {
                                id,
                                start_us,
                                end_us,
                                text: q.field("text")?.string()?.to_owned(),
                            });
                        }
                        Layer::Lyrics {
                            id: layer_id,
                            x: l.field("x")?.num()?,
                            y: l.field("y")?.num()?,
                            font_family: l.field("fontFamily")?.string()?.to_owned(),
                            font_size,
                            color: l.field("color")?.color()?,
                            opacity: l.field("opacity")?.unit()?,
                            keys: l.opacity_keys()?,
                            cues,
                        }
                    }
                    "bass-pulse" => {
                        let b = l.field("binding")?;
                        for (name, want) in [("source", "bass"), ("property", "scale")] {
                            let f = b.field(name)?;
                            if f.string()? != want {
                                return Err(f.err(format!("expected {want}")));
                            }
                        }
                        Layer::BassPulse {
                            color: l.field("color")?.color()?,
                            opacity: l.field("opacity")?.unit()?,
                            keys: l.opacity_keys()?,
                            gain: b.field("gain")?.num()?,
                        }
                    }
                    "waveform" => Layer::Waveform {
                        keys: l.opacity_keys()?,
                        color: l.field("color")?.color()?,
                        opacity: l.field("opacity")?.unit()?,
                        y: l.field("y")?.num()?,
                    },
                    _ => return Err(ty.err("unknown layer type")),
                };
                layers.push(layer);
            }
            scenes.push(Scene {
                id,
                start,
                end,
                layers,
            });
        }
        Ok(Self {
            document,
            canvas,
            duration,
            audio,
            offset,
            assets,
            scenes,
        })
    }
}
