//! Synthetic M0 CPU worker. Studio projects, rich text shaping and arbitrary inputs
//! are intentionally outside this benchmark. Node validates the manifest and stages output.
use serde::Deserialize;
use skia_safe::{
    font, images, surfaces, AlphaType, Color, ColorType, Data, FilterMode, Font, FontMgr, Image,
    ImageInfo, Paint, PaintStyle, Path, Rect,
};
use std::{
    error::Error,
    fs,
    io::{self, Read, Write},
    process::{Child, Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    ffmpeg: String,
    video: String,
    font: String,
    output: String,
    profile: String,
    width: usize,
    height: usize,
    fps: u32,
    frames: usize,
    crf: u8,
    concurrency: u8,
    cues: Vec<Cue>,
    features: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Cue {
    start_us: u64,
    end_us: u64,
    text: String,
}
#[derive(Deserialize)]
struct Analysis {
    fps: u32,
    frames: Vec<Features>,
}
#[derive(Deserialize)]
struct Features {
    bass: f32,
    waveform: Vec<f32>,
}

// Always reap the sibling if decoding, rasterization or encoding fails.
struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn at(frame: usize, fps: u32, cue: &Cue) -> Option<(f32, f32)> {
    let t = frame as u128 * 1_000_000;
    let scale = fps as u128;
    let (start, end) = (cue.start_us as u128 * scale, cue.end_us as u128 * scale);
    if t < start || t >= end {
        return None;
    }
    let elapsed_ms = (t - start) as f32 / (fps as f32 * 1000.);
    let remaining_ms = (end - t) as f32 / (fps as f32 * 1000.);
    Some((
        (elapsed_ms.min(remaining_ms) / 120.).clamp(0., 1.),
        1. - (elapsed_ms / 180.).clamp(0., 1.),
    ))
}

fn checked_file(path: &str, max: u64) -> Result<Vec<u8>> {
    if fs::metadata(path)?.len() > max {
        return Err("benchmark asset exceeds size budget".into());
    }
    Ok(fs::read(path)?)
}

fn vignette(w: usize, h: usize, stride: usize) -> Result<Image> {
    let mut pixels = vec![0u8; stride * h];
    for y in 0..h {
        let dy = (2. * (y as f32 + 0.5) / h as f32 - 1.).powi(2);
        for x in 0..w {
            let r = ((2. * (x as f32 + 0.5) / w as f32 - 1.).powi(2) + dy).sqrt();
            pixels[y * stride + x * 4 + 3] =
                (255. * 0.45 * ((r - 0.40) / 0.60).clamp(0., 1.)).round() as u8;
        }
    }
    let info = ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        AlphaType::Premul,
        None,
    );
    images::raster_from_data(&info, Data::new_copy(&pixels), stride)
        .ok_or_else(|| "vignette image allocation".into())
}

fn render(job: Job) -> Result<()> {
    let (w, h, n) = (job.width, job.height, job.frames);
    let full = match job.profile.as_str() {
        "full" => true,
        "simple" => false,
        _ => return Err("unsupported profile".into()),
    };
    if w == 0
        || h == 0
        || w > 3840
        || h > 3840
        || w % 2 != 0
        || h % 2 != 0
        || !(1..=120).contains(&job.fps)
        || !(1..=36_000).contains(&n)
        || !(1..=16).contains(&job.concurrency)
        || job.crf > 51
    {
        return Err("invalid or oversized M0 render geometry".into());
    }
    if job.cues.is_empty()
        || job.cues.windows(2).any(|p| p[0].end_us > p[1].start_us)
        || job
            .cues
            .iter()
            .any(|c| c.start_us >= c.end_us || !c.text.is_ascii() || c.text.len() > 512)
    {
        return Err("expected ordered, non-overlapping ASCII benchmark captions".into());
    }
    let analysis: Option<Analysis> = if full {
        let a: Analysis = serde_json::from_slice(&checked_file(
            job.features.as_deref().ok_or("missing features")?,
            96 << 20,
        )?)?;
        if a.fps != job.fps
            || a.frames.len() != n
            || a.frames.iter().any(|f| {
                !(0.0..=1.0).contains(&f.bass)
                    || f.waveform.len() != 128
                    || f.waveform.iter().any(|v| !(-1.0..=1.0).contains(v))
            })
        {
            return Err("feature shape or values differ from fixture".into());
        }
        Some(a)
    } else {
        None
    };
    let scale = h as f32 / 1080.;
    let typeface = FontMgr::new()
        .new_from_data(&checked_file(&job.font, 32 << 20)?, None)
        .ok_or("cannot open benchmark font")?;
    if typeface.family_name() != "DejaVu Sans" {
        return Err("font file must match the fixture family: DejaVu Sans".into());
    }
    let mut font = Font::new(typeface, 64. * scale);
    font.set_subpixel(true).set_edging(font::Edging::AntiAlias);
    let (_, metrics) = font.metrics();
    let baseline = (h as f32 - metrics.ascent - metrics.descent) / 2.;
    let mut white = Paint::default();
    white.set_color(Color::WHITE).set_anti_alias(true);
    let widths: Vec<_> = job
        .cues
        .iter()
        .map(|c| font.measure_str(&c.text, None).0)
        .collect();
    let mut disk = Paint::default();
    disk.set_color(Color::from_argb(31, 244, 212, 138))
        .set_anti_alias(true);
    let mut wave = Paint::default();
    wave.set_style(PaintStyle::Stroke)
        .set_stroke_width(2. * scale)
        .set_color(Color::WHITE)
        .set_anti_alias(true);
    let stride = w * 4;
    // Fixed tightly packed RGBA rows. Skia never reads a foreign native row layout.
    let info = ImageInfo::new(
        (w as i32, h as i32),
        ColorType::RGBA8888,
        AlphaType::Opaque,
        None,
    );
    let shade = if full {
        Some(vignette(w, h, stride)?)
    } else {
        None
    };
    let mut decoded = vec![0; stride * h];
    let mut zoomed = if full { vec![0; stride * h] } else { vec![] };
    let dst = Rect::from_xywh(
        -0.02 * w as f32,
        -0.02 * h as f32,
        1.04 * w as f32,
        1.04 * h as f32,
    );
    let (dim, rate, count, threads, crf) = (
        format!("{w}x{h}"),
        job.fps.to_string(),
        n.to_string(),
        job.concurrency.to_string(),
        job.crf.to_string(),
    );
    let duration = format!("{:.9}", n as f64 / job.fps as f64);
    let started = std::time::Instant::now();
    // ffmpeg/Skia communicate top-to-bottom RGBA8888, not native-order N32.
    let mut dec = Process(
        Command::new(&job.ffmpeg)
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-threads",
                &threads,
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                &job.video,
                "-map",
                "0:v:0",
                "-an",
                "-sn",
                "-dn",
                "-frames:v",
                &count,
                "-filter_threads",
                &threads,
                "-vf",
                &format!("scale={w}:{h}:flags=bilinear"),
                "-fps_mode",
                "passthrough",
                "-threads:v",
                &threads,
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()?,
    );
    let mut enc = Process(
        Command::new(&job.ffmpeg)
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-n",
                "-f",
                "rawvideo",
                "-pixel_format",
                "rgba",
                "-video_size",
                &dim,
                "-framerate",
                &rate,
                "-i",
                "pipe:0",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                &job.video,
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-t",
                &duration,
                "-filter_threads",
                &threads,
                "-c:v",
                "libx264",
                "-threads:v",
                &threads,
                "-preset",
                "medium",
                "-crf",
                &crf,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-ar",
                "48000",
                "-movflags",
                "+faststart",
                &job.output,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()?,
    );
    let mut input = dec.0.stdout.take().ok_or("decoder pipe")?;
    let mut output = enc.0.stdin.take().ok_or("encoder pipe")?;
    let mut ci = 0;
    for i in 0..n {
        input
            .read_exact(&mut decoded)
            .map_err(|e| format!("decode frame {i}/{n}: {e}"))?;
        // The zoomed source must not alias the destination. Simple captions draw
        // directly on decoded pixels; full FX needs one frame-sized Skia image.
        let source = if full {
            Some(
                images::raster_from_data(&info, Data::new_copy(&decoded), stride)
                    .ok_or("source image")?,
            )
        } else {
            None
        };
        let target = if full { &mut zoomed } else { &mut decoded };
        {
            let mut surface =
                surfaces::wrap_pixels(&info, target, Some(stride), None).ok_or("wrap RGBA rows")?;
            let canvas = surface.canvas();
            if let (Some(ref src), Some(ref mask), Some(ref a)) = (source, &shade, &analysis) {
                canvas.draw_image_rect_with_sampling_options(
                    src,
                    None,
                    dst,
                    FilterMode::Linear,
                    &Paint::default(),
                );
                canvas.draw_image(mask, (0., 0.), None);
                let feature = &a.frames[i];
                canvas.draw_circle(
                    (w as f32 / 2., h as f32 / 2.),
                    180. * scale * (1. + 0.22 * feature.bass),
                    &disk,
                );
                let mut path = Path::new();
                for (k, s) in feature.waveform.iter().enumerate() {
                    let pt = (
                        w as f32 * (k as f32 / 127.),
                        0.78 * h as f32 + 70. * scale * s,
                    );
                    if k == 0 {
                        path.move_to(pt);
                    } else {
                        path.line_to(pt);
                    }
                }
                canvas.draw_path(&path, &wave);
            }
            let now = i as u128 * 1_000_000;
            while ci < job.cues.len() && job.cues[ci].end_us as u128 * job.fps as u128 <= now {
                ci += 1;
            }
            if let Some(c) = job.cues.get(ci) {
                if let Some((opacity, move_fraction)) = at(i, job.fps, c) {
                    white.set_alpha_f(opacity);
                    canvas.draw_str(
                        &c.text,
                        (
                            (w as f32 - widths[ci]) / 2.,
                            baseline + 24. * scale * move_fraction,
                        ),
                        &font,
                        &white,
                    );
                }
            }
        }
        output
            .write_all(target)
            .map_err(|e| format!("encode frame {i}/{n}: {e}"))?;
        if i == 0 {
            eprintln!(
                "first_raw_frame_submitted_ms={}",
                started.elapsed().as_millis()
            );
        }
    }
    drop(output);
    drop(input);
    let ds = dec.0.wait()?;
    let es = enc.0.wait()?;
    if !ds.success() || !es.success() {
        return Err(format!("FFmpeg decoder={ds} encoder={es}").into());
    }
    Ok(())
}

fn main() {
    let go = || -> Result<()> {
        let mut bytes = Vec::new();
        io::stdin().take(1_048_577).read_to_end(&mut bytes)?;
        if bytes.len() > 1_048_576 {
            return Err("worker config too large".into());
        }
        render(serde_json::from_slice(&bytes)?)
    };
    if let Err(e) = go() {
        eprintln!("native M0: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cue(s: u64, e: u64) -> Cue {
        Cue {
            start_us: s,
            end_us: e,
            text: "test".into(),
        }
    }
    #[test]
    fn half_open_cues() {
        let c = cue(1_000_000, 2_000_000);
        assert_eq!(at(29, 30, &c), None);
        assert_eq!(at(30, 30, &c), Some((0., 1.)));
        assert!(at(59, 30, &c).is_some());
        assert_eq!(at(60, 30, &c), None);
    }
    #[test]
    fn subframe_cue() {
        let c = cue(1_000_001, 1_999_999);
        assert_eq!(at(30, 30, &c), None);
        assert!(at(31, 30, &c).is_some());
    }
    #[test]
    fn fade_and_motion() {
        let c = cue(0, 1_000_000);
        let (a, y) = at(2, 30, &c).unwrap();
        assert!((a - 5. / 9.).abs() < 0.00001);
        assert!(y > 0. && y < 1.);
        assert_eq!(at(6, 30, &c), Some((1., 0.)));
        let (a, y) = at(29, 30, &c).unwrap();
        assert!((a - 5. / 18.).abs() < 0.00001);
        assert_eq!(y, 0.);
    }
}
