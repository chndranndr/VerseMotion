//! Authenticated bridge's private stdio child. There is no socket and requests
//! cannot choose roots, fonts, tools, arbitrary outputs or shell commands.
use super::{budget, media, Args, DOC_LIMIT};
use crate::util::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    fs,
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    time::Instant,
};
use versemotion_audio::AudioAnalysis;
use versemotion_core::{DrawCommand, Project};
use versemotion_draw::Renderer;

const MAX_ACTIVE_SOURCE: u64 = 512 << 20;
const MAX_AUDIO_SECONDS: u64 = 1800;
const MAX_LINE: usize = 64 << 10;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    request_id: u64,
    revision: u64,
    frame: u64,
    project: PathBuf,
    output: PathBuf,
}

#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    size: u64,
    mtime: std::time::SystemTime,
    #[cfg(unix)]
    unix: (u64, u64, i64, i64),
}
fn stamp(file: &Path) -> Result<Stamp> {
    let m = fs::symlink_metadata(file)?;
    if !m.is_file() {
        return Err("source is not a regular file".into());
    }
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    Ok(Stamp {
        size: m.len(),
        mtime: m.modified()?,
        #[cfg(unix)]
        unix: (m.dev(), m.ino(), m.ctime(), m.ctime_nsec()),
    })
}
struct Frozen {
    _dir: Scratch,
    file: PathBuf,
    stamp: Stamp,
    content: String,
}
/// Hash the exact immutable bytes, not decoded media or pathname. The ffmpeg
/// hash muxer is already part of the mandatory media runtime.
fn digest(path: &Path) -> Result<String> {
    let mut cmd = ffmpeg();
    cmd.args(["-f", "data", "-protocol_whitelist", "file", "-i"])
        .arg(path)
        .args([
            "-map", "0:0", "-c", "copy", "-f", "hash", "-hash", "sha256", "pipe:1",
        ]);
    let line = String::from_utf8(capture(&mut cmd, 256)?)?;
    let hex = line
        .trim()
        .strip_prefix("SHA256=")
        .ok_or("invalid fingerprint")?;
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid fingerprint".into());
    }
    Ok(hex.to_owned())
}

struct State {
    root: PathBuf,
    fast_preview: bool,
    output: PathBuf,
    font: Option<PathBuf>,
    frozen: BTreeMap<PathBuf, Frozen>,
    audio: Option<(String, AudioAnalysis)>,
    renderer: Option<(Option<String>, Renderer)>,
    // Content identities for current static RGBA frames retained by Inputs.
    images: BTreeMap<String, String>,
    inputs: media::Inputs,
    scratch: Scratch,
}
// Win32 input uses C:\... while fs::canonicalize returns a verbatim path.
// Comparing validated parent directories, not path prefixes, keeps the scope.
fn direct_child(file: &Path, root: &Path) -> Result<bool> {
    let Some(parent) = file.parent() else { return Ok(false); };
    if parent == root { return Ok(true); }
    #[cfg(windows)]
    if file.is_absolute() && !file.components().any(|c| c == std::path::Component::ParentDir) {
        return Ok(parent.canonicalize()? == root);
    }
    Ok(false)
}
impl State {
    fn input(&mut self, p: &Path) -> Result<(PathBuf, String)> {
        let before = stamp(p)?;
        // Unix ctime/inode also catch replacement and timestamp-preserving rewrites.
        // Where no reliable change stamp exists, re-freeze & rehash before reuse.
        if cfg!(unix) {
            if let Some(f) = self.frozen.get(p).filter(|f| f.stamp == before) {
                return Ok((f.file.clone(), f.content.clone()));
            }
        }
        self.frozen.remove(p);
        let retained = self.frozen.values().map(|f| f.stamp.size).sum::<u64>();
        if before.size > MAX_ACTIVE_SOURCE.saturating_sub(retained) {
            return Err("preview source budget exceeded (512 MiB); use a one-shot frame".into());
        }
        budget(&self.scratch.0, before.size)?;
        let d = Scratch::new(&self.scratch.0)?;
        let mut file = d.0.join("asset");
        if let Some(ext) = p.extension() {
            file.set_extension(ext);
        }
        freeze(p, &file, None)?;
        if stamp(p)? != before {
            return Err("source changed during snapshot; retry".into());
        }
        let content = digest(&file)?;
        self.frozen.insert(
            p.to_owned(),
            Frozen {
                _dir: d,
                file: file.clone(),
                stamp: before,
                content: content.clone(),
            },
        );
        Ok((file, content))
    }
    fn render(&mut self, r: &Request) -> Result<Value> {
        let began = Instant::now();
        if !r.project.is_absolute() || !direct_child(&r.project, &self.root)? {
            return Err("project must be a direct child of the approved root".into());
        }
        let project_file = r.project.canonicalize()?;
        if project_file.parent() != Some(&self.root) || !fs::symlink_metadata(&r.project)?.is_file() {
            return Err(
                "project must be a regular direct child of the approved project root".into(),
            );
        }
        if !r.output.is_absolute()
            || !direct_child(&r.output, &self.output)?
            || r.output.extension() != Some(OsStr::new("png"))
        {
            return Err("output must be a PNG directly in the private output directory".into());
        }
        if fs::symlink_metadata(&r.output).is_ok() {
            return Err("preview will not overwrite an existing file".into());
        }
        let doc = read_text(&project_file, DOC_LIMIT)?;
        let project = Project::from_json(&doc)?;
        project.validate_range(r.frame, r.frame.checked_add(1).ok_or("frame overflow")?)?;
        let canvas = project.canvas();
        if canvas.fps > 240
            || canvas.width.max(canvas.height) > 16384
            || u64::from(canvas.width) * u64::from(canvas.height) > 16_777_216
        {
            return Err("canvas exceeds CPU worker profile".into());
        }
        let resolved = project.resolve_assets(&self.root)?;
        if !resolved.missing.is_empty() {
            return Err("missing assets (relink required)".into());
        }
        let audio_path = resolved
            .available
            .get(project.audio_asset_id())
            .ok_or("audio missing")?
            .clone();
        let plan0 = project.evaluate_frame(r.frame, 0.)?;
        let needed: BTreeMap<_, _> = plan0
            .commands
            .iter()
            .filter_map(|c| match c {
                DrawCommand::Image { asset_id, .. } => Some((asset_id.clone(), true)),
                DrawCommand::Video { asset_id, .. } => Some((asset_id.clone(), false)),
                _ => None,
            })
            .collect();
        if needed.len() > 12 || needed.values().filter(|x| !**x).count() > 4 {
            return Err("active media layer budget exceeded".into());
        }
        let mut paths: BTreeSet<_> = needed
            .keys()
            .map(|id| resolved.available[id].clone())
            .collect();
        paths.insert(audio_path.clone());
        if let Some(f) = &self.font {
            paths.insert(f.clone());
        }
        self.frozen.retain(|p, _| paths.contains(p));
        let (audio, d) = self.input(&audio_path)?;
        let audio_hit = self.audio.as_ref().is_some_and(|(k, _)| k == &d);
        if !audio_hit {
            self.audio = None; // dispose old private PCM before allocating replacement
            let info = probe(&audio, "stream=codec_type:format=duration", false)?;
            let seconds = info["format"]["duration"]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok());
            if !info["streams"]
                .as_array()
                .is_some_and(|a| a.iter().any(|s| s["codec_type"] == "audio"))
                || !seconds
                    .is_some_and(|n| n.is_finite() && n > 0. && n <= MAX_AUDIO_SECONDS as f64)
            {
                return Err("preview requires an audio stream of known duration up to 30 minutes; use a one-shot frame".into());
            }
            budget(
                &self.scratch.0,
                (seconds.unwrap().ceil() as u64 + 1) * 48_000 * 4,
            )?;
            let analysis = versemotion_audio::analyze_preview_limited(
                &audio,
                &self.scratch.0,
                MAX_AUDIO_SECONDS * 48_000,
            )?;
            if analysis.sample_count() > MAX_AUDIO_SECONDS * 48_000 {
                return Err("preview PCM exceeds session budget".into());
            }
            self.audio = Some((d, analysis));
        }
        let font = self.font.clone().map(|p| self.input(&p)).transpose()?;
        let font_key = font.as_ref().map(|(_, d)| d.clone());
        if self.renderer.as_ref().is_none_or(|(d, _)| d != &font_key) {
            let files = font.map(|(f, _)| vec![f]).unwrap_or_default();
            self.renderer = Some((font_key, Renderer::new(&files)?));
        }
        let feature = self
            .audio
            .as_ref()
            .unwrap()
            .1
            .at_frame(r.frame, canvas.fps)?;
        let plan = project.evaluate_frame(r.frame, feature.bass)?;
        let mut images = BTreeMap::new();
        let mut frozen = BTreeMap::new();
        for (id, is_image) in needed {
            let (path, identity) = self.input(&resolved.available[&id])?;
            if is_image {
                images.insert(id.clone(), identity);
            }
            frozen.insert(id, path);
        }
        let keep = images
            .iter()
            .filter(|(id, d)| self.images.get(*id) == Some(*d))
            .map(|(id, _)| id.clone())
            .collect();
        self.inputs.begin_seek(canvas.fps, &keep);
        // If prepare fails halfway, don't reuse any partially replaced buffers.
        self.images.clear();
        if let Err(e) = self.inputs.prepare(&plan, &frozen) {
            self.inputs = media::Inputs::new(canvas.fps);
            return Err(e);
        }
        // An idle session must not hold FFmpeg processes blocked on full pipes.
        self.inputs.end_seek();
        self.images = images;
        let frame = self.renderer.as_ref().unwrap().1.render(
            &canvas,
            &plan,
            &self.inputs.frames,
            &feature.waveform,
        )?;
        // Encoder returns valid PNG bytes or error. The independent black-box test
        // byte-compares against the one-shot worker's fully ffprobed PNG.
        let temp = Scratch::new(&self.output)?;
        let png = temp.0.join("frame.png");
        let enc = Instant::now();
        let bytes = if self.fast_preview {
            frame.preview_png()?
        } else {
            frame.png()?
        };
        let enc_ms = enc.elapsed().as_secs_f64() * 1000.;
        let length = bytes.len();
        fs::write(&png, bytes)?;
        publish(&png, &r.output, false)?;
        Ok(
            json!({"ok":true,"requestId":r.request_id,"revision":r.revision,"frame":r.frame,
            "output":r.output,"warnings":frame.warnings,"textBounds":super::bounds_json(&frame.text_bounds),"audioCacheHit":audio_hit,"staticCacheHits":keep.len(),"pngMs":enc_ms,"pngBytes":length,
            "wallMs":began.elapsed().as_secs_f64()*1000.0}),
        )
    }
}

pub(super) fn session(args: &Args) -> Result<()> {
    let dir = |k: &str| -> Result<PathBuf> {
        let p = Path::new(args.req(k)?).canonicalize()?;
        if !p.is_dir() {
            return Err(format!("--{k} must be a directory").into());
        }
        Ok(p)
    };
    let root = dir("project-root")?;
    let output = dir("output-dir")?;
    if root == output {
        return Err("output directory must be private and distinct from project root".into());
    }
    let scratch = Scratch::new(&output)?;
    let font = args
        .opt("font")
        .map(|p| Path::new(p).canonicalize())
        .transpose()?;
    let mut state = State {
        root,
        fast_preview: args.fast_preview,
        output,
        font,
        frozen: BTreeMap::new(),
        audio: None,
        renderer: None,
        images: BTreeMap::new(),
        inputs: media::Inputs::new(30),
        scratch,
    };
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let n = (&mut input)
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        if n > MAX_LINE {
            return Err("preview protocol line exceeds 64 KiB".into());
        }
        let response=match serde_json::from_slice::<Request>(&buf){
            Err(e)=>json!({"ok":false,"error":e.to_string()}),
            Ok(r)=>state.render(&r).unwrap_or_else(|e|json!({"ok":false,"requestId":r.request_id,"revision":r.revision,"frame":r.frame,"error":e.to_string()})),
        };
        writeln!(out, "{response}")?;
        out.flush()?;
    }
    Ok(())
}
