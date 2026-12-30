//! Offline immutable project jobs. The parent owns publication and cleanup; on Unix
//! an isolated process group makes even a blocked FFmpeg read/write cancellable.
mod create;
mod media;
mod preview;
mod util;
mod waveform;
#[cfg(windows)]
mod windows_host;
use media::{Encoder, Inputs};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::{OsStr, OsString},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use util::*;
use versemotion_core::Project;

const DOC_LIMIT: u64 = 16 << 20;
struct Args {
    verb: String,
    flags: BTreeMap<String, OsString>,
    overwrite: bool,
    fast_preview: bool,
}
impl Args {
    fn parse() -> Result<Self> {
        let mut it = std::env::args_os().skip(1);
        let verb = it.next().and_then(|v| v.into_string().ok()).ok_or(
            "expected new, inspect, validate, frame, preview-session, export, analyze, relink or import-lrc",
        )?;
        let extra: &[&str] = match verb.as_str() {
            "inspect" | "validate" => &[],
            "preview-session" => &["project-root", "output-dir", "font"],
            "new" => &["output","title","image","audio","video","lrc","width","height","fps","cancel-file"],
            "analyze" => &["cancel-file", "cache-dir"],
            "frame" => &["frame", "output", "font", "cancel-file", "cache-dir"],
            "export" => &[
                "start-frame",
                "end-frame",
                "output",
                "font",
                "cancel-file",
                "cache-dir",
            ],
            "relink" => &["asset", "path", "output"],
            "import-lrc" => &["layer", "lrc", "output"],
            _ => return Err(
                "unknown command; expected new, inspect, validate, frame, preview-session, export, analyze, relink or import-lrc"
                    .into(),
            ),
        };
        let mut flags = BTreeMap::new();
        let mut overwrite = false;
        let mut fast_preview = false;
        while let Some(name) = it.next() {
            let name = name
                .to_str()
                .and_then(|s| s.strip_prefix("--"))
                .ok_or("expected --option")?;
            if name == "fast-preview" && matches!(verb.as_str(), "frame" | "preview-session") && !fast_preview {
                fast_preview = true;
                continue;
            }
            if name == "overwrite" && verb != "new" && extra.contains(&"output") && !overwrite {
                overwrite = true;
                continue;
            }
            if (name != "project" || matches!(verb.as_str(), "new" | "preview-session")) && !extra.contains(&name) {
                return Err(format!("unexpected option --{name}").into());
            }
            let value = it
                .next()
                .ok_or_else(|| format!("missing value for --{name}"))?;
            if flags.insert(name.into(), value).is_some() {
                return Err(format!("duplicate --{name}").into());
            }
        }
        Ok(Self {
            verb,
            flags,
            overwrite,
            fast_preview,
        })
    }
    fn opt(&self, k: &str) -> Option<&OsStr> {
        self.flags.get(k).map(OsString::as_os_str)
    }
    fn req(&self, k: &str) -> Result<&OsStr> {
        self.opt(k).ok_or_else(|| format!("missing --{k}").into())
    }
    fn string(&self, k: &str) -> Result<&str> {
        self.req(k)?
            .to_str()
            .ok_or_else(|| format!("--{k} must be UTF-8").into())
    }
    fn num(&self, k: &str) -> Result<Option<u64>> {
        self.opt(k)
            .map(|s| {
                s.to_str()
                    .ok_or("expected frame index")?
                    .parse::<u64>()
                    .map_err(Into::into)
            })
            .transpose()
    }
}
#[derive(Serialize, Deserialize)]
struct Job {
    snapshot: PathBuf,
    paths: BTreeMap<String, PathBuf>,
    product: PathBuf,
    receipt: PathBuf,
    font: Vec<PathBuf>,
    cache: Option<PathBuf>,
    first: u64,
    end: u64,
    still: bool,
    #[serde(default)]
    fast_preview: bool,
}
fn bounds_json(bounds: &[versemotion_draw::TextBounds]) -> Vec<Value> {
    bounds.iter().map(|b| json!({"sceneId":b.scene_id,"layerId":b.layer_id,"cueId":b.cue_id,"x":b.x,"y":b.y,"width":b.width,"height":b.height,"anchorX":b.anchor_x,"anchorY":b.anchor_y})).collect()
}
fn child(job: Job) -> std::result::Result<(), (&'static str, Box<dyn std::error::Error>)> {
    let mut st = "validating";
    let work = (|| -> Result<()> {
        let project = Project::load(&job.snapshot)?;
        let canvas = project.canvas();
        let audio = &job.paths[project.audio_asset_id()];
        if !job.still {
            let enc = String::from_utf8(capture(ffmpeg().arg("-encoders"), 256 << 10)?)?;
            if ![" libx264 ", " aac "].iter().all(|s| enc.contains(s)) {
                return Err("FFmpeg must include libx264 and AAC encoders".into());
            }
        }
        let ainfo = probe(audio, "stream=codec_type", false)?;
        if !ainfo["streams"]
            .as_array()
            .is_some_and(|ss| ss.iter().any(|s| s["codec_type"] == "audio"))
        {
            return Err("selected audio asset has no usable audio stream".into());
        }
        let renderer = versemotion_draw::Renderer::new(&job.font)?;
        st = "analyzing";
        stage(st);
        let features = versemotion_audio::analyze_with_scratch(
            audio,
            None,
            job.cache.as_deref(),
            parent(&job.receipt),
        )?;
        let (a, b) = media::samples(job.first, job.end, canvas.fps, project.duration_us())?;
        if !job.still && features.sample_count() < b {
            return Err(format!(
                "selected audio is short: {} samples available, need {b}",
                features.sample_count()
            )
            .into());
        }
        st = "rendering";
        let count = job.end - job.first;
        eprintln!(
            "{}",
            json!({"stage":st,"completedFrames":0,"totalFrames":count})
        );
        let mut inputs = Inputs::new(canvas.fps);
        let mut warnings = BTreeSet::new();
        let mut enc = if job.still {
            None
        } else {
            Some(Encoder::open(canvas, audio, a, b, &job.product)?)
        };
        let mut text_bounds = Vec::new();
        for i in job.first..job.end {
            let feature = features.at_frame(i, canvas.fps)?;
            let plan = project.evaluate_frame(i, feature.bass)?;
            inputs.prepare(&plan, &job.paths)?;
            let frame = renderer.render(&canvas, &plan, &inputs.frames, &feature.waveform)?;
            warnings.extend(frame.warnings.iter().cloned());
            if let Some(e) = &mut enc {
                e.frame(&frame.rgba)?
            } else {
                text_bounds = bounds_json(&frame.text_bounds);
                fs::write(&job.product, if job.fast_preview { frame.preview_png()? } else { frame.png()? })?;
            }
            eprintln!(
                "{}",
                json!({"stage":st,"completedFrames":i-job.first+1,"totalFrames":count})
            );
        }
        drop(inputs);
        st = "finalizing";
        stage(st);
        let probe = if let Some(mut enc) = enc {
            enc.finish()?;
            media::verify(&job.product, canvas, count, b - a)?
        } else {
            // Read/decode the PNG, not just its header.
            let info = probe(
                &job.product,
                "stream=codec_name,width,height,nb_read_frames",
                true,
            )?;
            let s = &info["streams"][0];
            if s["codec_name"] != "png"
                || s["width"] != canvas.width
                || s["height"] != canvas.height
                || s["nb_read_frames"] != "1"
            {
                return Err("PNG verification failed".into());
            }
            info
        };
        let mut receipt = json!({"stage":"complete","startFrame":job.first,"endFrame":job.end,"frames":count,"audioSamples":if job.still{0}else{b-a},"warnings":warnings,"probe":probe,"analysisCacheHit":features.cache_hit()});
        if job.still { receipt["textBounds"] = json!(text_bounds); }
        fs::write(job.receipt, serde_json::to_vec(&receipt)?)?;
        Ok(())
    })();
    work.map_err(|e| (st, e))
}
fn internal(path: &Path) -> i32 {
    let data = read_text(path, DOC_LIMIT)
        .and_then(|x| serde_json::from_str::<Job>(&x).map_err(Into::into));
    match data {
        Ok(job) => match child(job) {
            Ok(()) => 0,
            Err((s, e)) => {
                message(s, &e);
                1
            }
        },
        Err(e) => {
            message("validating", &e);
            1
        }
    }
}
fn run_child(scratch: &Scratch, job: &Job, marker: Option<&Path>) -> Result<()> {
    run_task(scratch, job, "--internal-job", marker)
}
fn run_task(
    scratch: &Scratch,
    job: &impl Serialize,
    mode: &str,
    marker: Option<&Path>,
) -> Result<()> {
    let desc = scratch.0.join("job.json");
    fs::write(&desc, serde_json::to_vec(job)?)?;
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg(mode)
        .arg(desc)
        .env("TMPDIR", &scratch.0)
        .env("TEMP", &scratch.0)
        .env("TMP", &scratch.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn()?;
    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() {
                return check(marker);
            }
            return Err(format!("worker subprocess exited {status}; see stage error above").into());
        }
        match cancelled(marker) {
            Ok(false) => thread::sleep(Duration::from_millis(20)),
            cause => {
                #[cfg(unix)]
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                #[cfg(not(unix))]
                {
                    let _ = child.kill();
                }
                child.wait()?;
                cause?;
                return Err("cancelled".into());
            }
        }
    }
}
fn budget(dir: &Path, bytes: u64) -> Result<()> {
    #[cfg(windows)]
    if windows_host::free_bytes(dir)? < bytes {
        return Err(format!("insufficient disk space: estimated {bytes} bytes").into());
    }
    #[cfg(unix)]
    {
        use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
        let path = CString::new(dir.as_os_str().as_bytes())?;
        let mut s = MaybeUninit::uninit();
        let stat = unsafe {
            if libc::statvfs(path.as_ptr(), s.as_mut_ptr()) != 0 {
                return Err(io::Error::last_os_error().into());
            }
            s.assume_init()
        };
        let free = (stat.f_bavail as u128) * (stat.f_frsize as u128);
        if free < bytes as u128 {
            return Err(format!(
                "insufficient disk space: estimated {bytes} bytes, {free} available"
            )
            .into());
        }
    }
    Ok(())
}
fn run(st: &mut &'static str) -> Result<Value> {
    let start = Instant::now();
    let args = Args::parse()?;
    if args.verb == "new" {
        return create::run(&args);
    }
    let project_file = PathBuf::from(args.req("project")?).canonicalize()?;
    let root = parent(&project_file);
    let doc = read_text(&project_file, DOC_LIMIT)?;
    let project = Project::from_json(&doc)?;
    let canvas = project.canvas();
    let assets = project.resolve_assets(root)?;
    let inspect = json!({"schemaVersion":1,"totalFrames":project.total_frames(),"durationUs":project.duration_us(),"canvas":{"width":canvas.width,"height":canvas.height,"fps":canvas.fps},"available":assets.available,"missing":assets.missing,"document":project.document()});
    if args.verb == "inspect" {
        return Ok(inspect);
    }
    if args.verb == "analyze" {
        let audio = assets
            .available
            .get(project.audio_asset_id())
            .ok_or("selected audio missing (relink required)")?;
        *st = "analyzing";
        stage(st);
        return waveform::analyze(
            audio,
            project.duration_us(),
            args.opt("cache-dir").map(PathBuf::from),
            args.opt("cancel-file").map(Path::new),
        );
    }
    let edit = matches!(args.verb.as_str(), "relink" | "import-lrc");
    if !edit && !assets.missing.is_empty() {
        return Err(format!(
            "missing assets (relink required): {}",
            json!(assets.missing)
        )
        .into());
    }
    if args.verb == "validate" {
        return Ok(inspect);
    }
    let output = PathBuf::from(args.req("output")?);
    let dir = parent(&output).canonicalize()?;
    let out = dir.join(output.file_name().ok_or("output requires a filename")?);
    if let Ok(m) = fs::symlink_metadata(&out) {
        if !args.overwrite {
            return Err("output exists; use --overwrite to replace".into());
        }
        if !m.is_file() {
            return Err("output must be a regular file, not a directory or symlink".into());
        }
        if !edit && same_file(&out, &project_file)? {
            return Err("refusing to overwrite project document".into());
        }
        for p in assets.available.values() {
            if same_file(&out, p)? {
                return Err("refusing to overwrite source media".into());
            }
        }
    }
    let scratch = Scratch::new(&dir)?;
    if edit {
        if dir != root {
            return Err(
                "save edited projects beside the original to preserve relative assets".into(),
            );
        }
        let (revised, diagnostics) = if args.verb == "relink" {
            (
                project.relink(args.string("asset")?, args.string("path")?, root)?,
                Vec::new(),
            )
        } else {
            let lrc = Path::new(args.req("lrc")?);
            if out.exists() && same_file(&out, lrc)? {
                return Err("refusing to overwrite imported lyrics".into());
            }
            project
                .import_lrc_with_diagnostics(args.string("layer")?, &read_text(lrc, DOC_LIMIT)?)?
        };
        if out.exists() {
            for p in revised.resolve_assets(root)?.available.values() {
                if same_file(&out, p)? {
                    return Err("refusing to overwrite relinked media".into());
                }
            }
        }
        let p = scratch.0.join("revision.json");
        fs::write(&p, revised.to_json())?;
        Project::load(&p)?;
        publish(&p, &out, args.overwrite)?;
        return Ok(
            json!({"stage":"complete","output":out,"document":revised.document(),"diagnostics":diagnostics.into_iter().map(|d|d.to_string()).collect::<Vec<_>>()}),
        );
    }
    let still = args.verb == "frame";
    if !out
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|s| s.eq_ignore_ascii_case(if still { "png" } else { "mp4" }))
    {
        return Err("wrong output extension for command".into());
    }
    let (first, end) = if still {
        let n = args.num("frame")?.ok_or("missing --frame")?;
        (n, n.checked_add(1).ok_or("invalid frame index")?)
    } else {
        (
            args.num("start-frame")?.unwrap_or(0),
            args.num("end-frame")?.unwrap_or(project.total_frames()),
        )
    };
    project.validate_range(first, end)?;
    if u64::from(canvas.width) * u64::from(canvas.height) > 16_777_216
        || canvas.width > 16384
        || canvas.height > 16384
        || canvas.fps > 240
    {
        return Err("canvas exceeds CPU worker profile".into());
    }
    if !still && (canvas.width % 2 != 0 || canvas.height % 2 != 0) {
        return Err("H.264 requires even dimensions".into());
    }
    let marker = args.opt("cancel-file").map(Path::new);
    check(marker)?;
    let project_tmp = scratch.0.join("snapshot.json");
    fs::write(&project_tmp, doc)?;
    let sources: BTreeSet<&PathBuf> = assets.available.values().collect();
    let mut estimate = 0u64;
    for p in &sources {
        estimate = estimate.saturating_add(p.metadata()?.len())
    }
    // Copies + mono analysis PCM + two-frame rendering/encoding headroom.
    estimate = estimate
        .saturating_add(project.duration_us().saturating_mul(192) / 1000)
        .saturating_add(u64::from(canvas.width) * u64::from(canvas.height) * 8);
    budget(&dir, estimate)?;
    let mut frozen = BTreeMap::new();
    for (i, src) in sources.into_iter().enumerate() {
        let mut p = scratch.0.join(format!("asset-{i}"));
        if let Some(ext) = src.extension() {
            p.set_extension(ext);
        }
        freeze(src, &p, marker)?;
        frozen.insert(src.clone(), p);
    }
    let paths = assets
        .available
        .iter()
        .map(|(id, path)| (id.clone(), frozen[path].clone()))
        .collect();
    let mut font = vec![];
    if let Some(f) = args.opt("font") {
        let p = scratch.0.join("font");
        freeze(Path::new(f), &p, marker)?;
        font.push(p)
    }
    let job = Job {
        snapshot: project_tmp,
        paths,
        product: scratch
            .0
            .join(if still { "frame.png" } else { "export.mp4" }),
        receipt: scratch.0.join("receipt.json"),
        cache: args.opt("cache-dir").map(PathBuf::from),
        font,
        still,
        fast_preview: args.fast_preview,
        first,
        end,
    };
    *st = "worker";
    run_child(&scratch, &job, marker)?;
    *st = "finalizing";
    let mut result: Value = serde_json::from_str(&read_text(&job.receipt, 2 << 20)?)?;
    check(marker)?;
    publish(&job.product, &out, args.overwrite)?;
    result["output"] = json!(out);
    result["wallMs"] = json!(start.elapsed().as_millis() as u64);
    Ok(result)
}
fn main() {
    // Own all descendant FFmpeg/FFprobe processes even when the GUI force-stops
    // this worker. Internal modes already inherit the invoking worker's job.
    #[cfg(windows)]
    if !matches!(std::env::args_os().nth(1).as_deref().and_then(OsStr::to_str),
        Some("--internal-job" | "--internal-create" | "--internal-analysis")) {
        if let Err(e) = windows_host::own_process_tree() {
            message("starting", &e);
            std::process::exit(1);
        }
    }
    let mut args = std::env::args_os().skip(1);
    match args.next().as_deref().and_then(OsStr::to_str) {
        Some("preview-session") => {
            if let Err(e) = Args::parse().and_then(|a| preview::session(&a)) {
                message("preview-session", &e);
                std::process::exit(1);
            }
            return;
        }
        Some("--internal-create") => {
            std::process::exit(args.next().map_or(2, |p| create::internal(Path::new(&p))))
        }
        Some("--internal-job") => {
            std::process::exit(args.next().map_or(2, |p| internal(Path::new(&p))))
        }
        Some("--internal-analysis") => {
            std::process::exit(args.next().map_or(2, |p| waveform::internal(Path::new(&p))))
        }
        _ => {}
    }
    install_signals();
    let mut st = "validating";
    stage(st);
    match run(&mut st) {
        Ok(result) => {
            println!("{result}")
        }
        Err(e) => {
            let c = e.to_string() == "cancelled";
            message(if c { "cancelled" } else { st }, &e);
            let _ = io::stderr().flush();
            std::process::exit(if c { 130 } else { 1 })
        }
    }
}
