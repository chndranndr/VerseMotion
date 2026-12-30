//! All Skia-specific types live on this side of the adapter. CPU is provisional;
//! the M0 comparison, not this implementation, decides the final backend.
use crate::{err, DrawError, MediaFrame, RenderedFrame, TextBounds};
use skia_safe::{
    font, gradient_shader, images, png_encoder, surfaces, AlphaType, Color, ColorSpace, ColorType,
    Data, FilterMode, Font, FontMgr, FontStyle, Image, ImageInfo, Paint, PaintStyle, PathBuilder,
    Rect, TileMode, Typeface,
};
use std::{collections::BTreeMap, path::PathBuf};
use versemotion_core::{Canvas, DrawCommand, Fit, FramePlan};
type Result<T> = std::result::Result<T, DrawError>;

const MAX_PIXELS: u64 = 4096 * 4096;
const MAX_DIMENSION: u32 = 16_384;
fn geometry(w: u32, h: u32) -> Result<(usize, usize)> {
    let pixels = u64::from(w) * u64::from(h);
    if pixels == 0 || pixels > MAX_PIXELS || w.max(h) > MAX_DIMENSION {
        return Err(err(format!(
            "unsupported raster size {w}x{h} (max 16,777,216 pixels and 16,384 per dimension)"
        )));
    }
    Ok((w as usize * 4, pixels as usize * 4))
}

fn info(w: u32, h: u32, a: AlphaType) -> ImageInfo {
    ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        a,
        ColorSpace::new_srgb(),
    )
}
fn raster(w: u32, h: u32, pixels: &[u8], a: AlphaType) -> Result<Image> {
    let (stride, size) = geometry(w, h)?;
    if pixels.len() != size {
        return Err(err(format!(
            "RGBA buffer has {} bytes; expected {size}",
            pixels.len()
        )));
    }
    images::raster_from_data(&info(w, h, a), Data::new_copy(pixels), stride)
        .ok_or_else(|| err("cannot create RGBA raster"))
}
pub(crate) fn png(f: &RenderedFrame) -> Result<Vec<u8>> {
    encode_png(f,&Default::default())
}
pub(crate) fn preview_png(f:&RenderedFrame) -> Result<Vec<u8>> {
    let mut options=png_encoder::Options::default();
    options.filter_flags=png_encoder::FilterFlag::SUB;
    options.z_lib_level=1;
    encode_png(f,&options)
}
fn encode_png(f:&RenderedFrame,options:&png_encoder::Options)->Result<Vec<u8>> {
    let image = raster(f.width, f.height, &f.rgba, AlphaType::Opaque)?;
    png_encoder::encode_image(None, &image, options)
        .map(|d| d.as_bytes().to_vec())
        .ok_or_else(|| err("PNG encoding failed"))
}
fn colored(rgb: [u8; 3], a: u8) -> Color {
    Color::from_argb(a, rgb[0], rgb[1], rgb[2])
}
fn alpha(value: f32) -> Result<u8> {
    if !(0.0..=1.0).contains(&value) {
        return Err(err("opacity outside [0,1]"));
    }
    Ok((value * 255.0).round() as u8)
}

pub struct Renderer {
    mgr: FontMgr,
    explicit: Vec<Typeface>,
}
impl Renderer {
    /// Explicit files take precedence over installed families and are loaded only once.
    /// Pin a regular font file for repeatable output across machines.
    pub fn new(font_paths: &[PathBuf]) -> Result<Self> {
        let mgr = FontMgr::new();
        let mut explicit = Vec::new();
        for p in font_paths {
            let meta = p
                .metadata()
                .map_err(|e| err(format!("font {}: {e}", p.display())))?;
            if !meta.is_file() || meta.len() > 64 * 1024 * 1024 {
                return Err(err(format!("invalid or oversized font: {}", p.display())));
            }
            let bytes = std::fs::read(p).map_err(|e| err(format!("font {}: {e}", p.display())))?;
            let face = mgr
                .new_from_data(&bytes, None)
                .ok_or_else(|| err(format!("unreadable font: {}", p.display())))?;
            explicit.push(face);
        }
        Ok(Self { mgr, explicit })
    }
    /// Evaluator already resolves visibility, keyframes, active text and bass binding.
    /// Only assets referenced by this plan are read. Sources never persist between calls.
    pub fn render(
        &self,
        canvas: &Canvas,
        plan: &FramePlan,
        frames: &BTreeMap<String, MediaFrame>,
        waveform: &[f32; 128],
    ) -> Result<RenderedFrame> {
        let (w, h) = (canvas.width, canvas.height);
        let (stride, size) = geometry(w, h)?;
        let (wf, hf) = (w as f32, h as f32);
        let mut rgba = vec![0; size];
        let mut warnings = Vec::new();
        let mut text_bounds = Vec::new();
        let viewport = Rect::from_wh(wf, hf);
        {
            // Opaque black plus source-over produces an opaque result; RGBA bytes are
            // consequently valid in both straight and premultiplied conventions.
            let mut surface =
                surfaces::wrap_pixels(&info(w, h, AlphaType::Premul), &mut rgba, stride, None)
                    .ok_or_else(|| err("could not allocate CPU surface"))?;
            let c = surface.canvas();
            c.clear(Color::BLACK);
            for cmd in &plan.commands {
                match cmd {
                    DrawCommand::Image { asset_id, fit } | DrawCommand::Video { asset_id, fit } => {
                        let f = frames
                            .get(asset_id)
                            .ok_or_else(|| err(format!("missing decoded frame for {asset_id}")))?;
                        let img = raster(f.width, f.height, &f.rgba, AlphaType::Unpremul)
                            .map_err(|e| err(format!("asset {asset_id}: {e}")))?;
                        let (sw, sh) = (f.width as f32, f.height as f32);
                        let scale = match fit {
                            Fit::Cover => (wf / sw).max(hf / sh),
                            Fit::Contain => (wf / sw).min(hf / sh),
                        };
                        let (dw, dh) = (sw * scale, sh * scale);
                        let dst = Rect::from_xywh((wf - dw) * 0.5, (hf - dh) * 0.5, dw, dh);
                        c.draw_image_rect_with_sampling_options(
                            &img,
                            None,
                            dst,
                            FilterMode::Linear,
                            &Paint::default(),
                        );
                    }
                    DrawCommand::Lyrics {
                        scene_id,
                        layer_id,
                        cue_id,
                        text,
                        x,
                        y,
                        font_family,
                        font_size,
                        color,
                        opacity,
                    } => {
                        if !x.is_finite()
                            || !y.is_finite()
                            || !font_size.is_finite()
                            || !(0.0 < *font_size && *font_size <= 4096.0)
                        {
                            return Err(err("invalid caption geometry or font size >4096"));
                        }
                        let a = alpha(*opacity)?;
                        if text.len() > 64 * 1024
                            || font_family.len() > 1024
                            || font_family.contains('\0')
                        {
                            return Err(err("invalid or oversized caption/font name"));
                        }
                        let face = self.face(font_family, text, &mut warnings)?;
                        let mut f = Font::new(face, *font_size);
                        f.set_subpixel(true).set_edging(font::Edging::AntiAlias);
                        let mut p = Paint::default();
                        p.set_color(colored(*color, a)).set_anti_alias(true);
                        let (spacing, metrics) = f.metrics();
                        let n = text.split('\n').count();
                        let baseline = *y
                            - ((n - 1) as f32 * spacing + metrics.ascent + metrics.descent) * 0.5;
                        let mut ink = Rect::new_empty();
                        for (i, line) in text.split('\n').enumerate() {
                            let line = line.strip_suffix('\r').unwrap_or(line);
                            let (advance, mut line_ink) = f.measure_str(line, None);
                            let origin = (*x - advance * 0.5, baseline + i as f32 * spacing);
                            c.draw_str(line, origin, &f, &p);
                            // Same face, text, size and fractional baseline as the pixel draw.
                            // The advance centers the line but is *not* its glyph ink width.
                            if a != 0 && !line_ink.is_empty() {
                                line_ink.offset(origin);
                                if line_ink.intersect(viewport) {
                                    ink.join(line_ink);
                                }
                            }
                        }
                        if !ink.is_empty() {
                            text_bounds.push(TextBounds {
                                scene_id: scene_id.clone(),
                                layer_id: layer_id.clone(),
                                cue_id: cue_id.clone(),
                                x: ink.left,
                                y: ink.top,
                                width: ink.width(),
                                height: ink.height(),
                                anchor_x: *x,
                                anchor_y: *y,
                            });
                        }
                    }
                    DrawCommand::BassPulse {
                        color,
                        opacity,
                        scale,
                    } => {
                        let a = alpha(*opacity)?;
                        let radius = wf.min(hf) * 0.36 * scale;
                        if !radius.is_finite() || radius <= 0.0 {
                            return Err(err("invalid bass pulse radius"));
                        }
                        let center = (wf * 0.5, hf * 0.5);
                        let stops = [colored(*color, a), colored(*color, 0)];
                        let shader = gradient_shader::radial(
                            center,
                            radius,
                            &stops[..],
                            None,
                            TileMode::Clamp,
                            None,
                            None,
                        )
                        .ok_or_else(|| err("invalid glow gradient"))?;
                        let mut p = Paint::default();
                        p.set_shader(shader).set_anti_alias(true);
                        c.draw_circle(center, radius, &p);
                    }
                    DrawCommand::Waveform { color, opacity, y } => {
                        let a = alpha(*opacity)?;
                        if !y.is_finite() || waveform.iter().any(|v| !(-1.0..=1.0).contains(v)) {
                            return Err(err("invalid waveform sample or center"));
                        }
                        let mut path = PathBuilder::new();
                        for (i, s) in waveform.iter().enumerate() {
                            let pt = (wf * i as f32 / 127.0, *y - s * hf * 0.12);
                            if i == 0 {
                                path.move_to(pt);
                            } else {
                                path.line_to(pt);
                            }
                        }
                        let mut p = Paint::default();
                        p.set_color(colored(*color, a))
                            .set_anti_alias(true)
                            .set_style(PaintStyle::Stroke)
                            .set_stroke_width((hf / 512.0).max(1.0));
                        c.draw_path(&path.detach(None), &p);
                    }
                }
            }
        }
        Ok(RenderedFrame {
            width: w,
            height: h,
            rgba,
            warnings,
            text_bounds,
        })
    }
    fn face(&self, family: &str, text: &str, warnings: &mut Vec<String>) -> Result<Typeface> {
        // The M0 Skia build has no ICU/HarfBuzz. Refuse scripts/runs requiring
        // contextual glyph substitution, mark placement, or bidi instead of silently
        // replacing them with misleading left-to-right per-codepoint glyphs.
        if text
            .split('\n')
            .any(|l| l.strip_suffix('\r').unwrap_or(l).contains('\r'))
        {
            return Err(err("caption contains a carriage return outside CRLF"));
        }
        if let Some(c) = text.chars().find(|c| !simple_char(*c)) {
            return Err(err(format!(
                "caption U+{:04X} needs unsupported shaping or contains a control",
                c as u32
            )));
        }
        let system = || self.mgr.match_family_style(family, FontStyle::normal());
        let explicit = self
            .explicit
            .iter()
            .find(|f| f.family_name().eq_ignore_ascii_case(family))
            .cloned();
        let matched = explicit.or_else(system);
        let exact = matched
            .as_ref()
            .is_some_and(|f| f.family_name().eq_ignore_ascii_case(family));
        let mut face = if exact {
            matched
        } else {
            self.explicit
                .first()
                .cloned()
                .or(matched)
                .or_else(|| {
                    self.mgr
                        .match_family_style("DejaVu Sans", FontStyle::normal())
                })
                .or_else(|| self.mgr.legacy_make_typeface(None, FontStyle::normal()))
        }
        .ok_or_else(|| err(format!("no installed or supplied face for {family}")))?;
        let visible = || text.chars().filter(|c| !matches!(c, '\n' | '\r'));
        let supports = |f: &Typeface| visible().all(|c| f.unichar_to_glyph(c as i32) != 0);
        if let Some(missing) = visible().find(|c| face.unichar_to_glyph(*c as i32) == 0) {
            face = self
                .explicit
                .iter()
                .find(|f| supports(f))
                .cloned()
                .or_else(|| {
                    self.mgr
                        .match_family_style_character(
                            family,
                            FontStyle::normal(),
                            &[],
                            missing as i32,
                        )
                        .filter(supports)
                })
                .ok_or_else(|| {
                    err(format!(
                        "no single local font covers caption (missing U+{:04X} in {})",
                        missing as u32,
                        face.family_name()
                    ))
                })?;
        }
        let actual = face.family_name();
        if !actual.eq_ignore_ascii_case(family) {
            let warning = format!("font substitution: requested {family}, using {actual}");
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
        }
        Ok(face)
    }
}
fn simple_char(c: char) -> bool {
    matches!(c,'\n'|'\r'|' '..='~'|'\u{00a0}'..='\u{02af}'|
        '\u{0370}'..='\u{0482}'|'\u{048a}'..='\u{052f}'|'\u{1e00}'..='\u{1eff}'|
        '\u{2010}'..='\u{2027}'|'\u{2030}'..='\u{205e}'|'\u{3000}'..='\u{303f}'|
        '\u{3041}'..='\u{3096}'|'\u{309b}'..='\u{30ff}'|'\u{3400}'..='\u{4dbf}'|
        '\u{4e00}'..='\u{9fff}'|'\u{ac00}'..='\u{d7a3}'|'\u{ff01}'..='\u{ff5e}')
}
