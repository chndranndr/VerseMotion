//! Construct a validated project from local, confined media. No asset is rewritten.
use crate::{run_task, util::*, Args};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self},
    path::{Path, PathBuf},
    process::Stdio,
};
use versemotion_core::Project;

const RATE: u64 = 48_000;
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Serialize, Deserialize)]
struct Job {
    visual: PathBuf,
    audio: PathBuf,
    image: bool,
    fps: u32,
    receipt: PathBuf,
}
fn as_us(s: &Value) -> Option<i128> {
    // FFprobe prints decimal microseconds. Avoid binary-float rounding in project times.
    let txt = s.as_str()?;
    let (sign, txt) = if let Some(x) = txt.strip_prefix('-') {
        (-1i128, x)
    } else {
        (1, txt)
    };
    let (secs, frac) = txt.split_once('.').unwrap_or((txt, ""));
    if secs.is_empty()
        || !secs.bytes().all(|b| b.is_ascii_digit())
        || frac.len() > 6
        || !frac.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let whole = secs.parse::<i128>().ok()?.checked_mul(1_000_000)?;
    let f = if frac.is_empty() {
        0
    } else {
        frac.parse::<i128>()
            .ok()?
            .checked_mul(10i128.pow(6 - frac.len() as u32))?
    };
    whole.checked_add(f)?.checked_mul(sign)
}
fn stream(info: &Value, kind: &str) -> Result<Value> {
    Ok(info["streams"]
        .as_array()
        .and_then(|ss| ss.iter().find(|s| s["codec_type"] == kind))
        .ok_or_else(|| format!("media has no {kind} stream"))?
        .clone())
}
fn audio_duration(path: &Path, info: &Value) -> Result<u64> {
    let st = stream(info, "audio")?;
    let mut c = ffmpeg();
    source(&mut c, path);
    // Same normalized time axis as analysis/export. Stream-count bytes, not full PCM
    // in memory. Account for initial gaps and clip decoded packet padding to the
    // declared audio playback end when ffprobe knows it.
    c.args([
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-af",
        "aresample=48000:async=1:first_pts=0:min_hard_comp=0.001",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped());
    let mut proc = Process::spawn(&mut c)?;
    let bytes = io::copy(&mut proc.child.stdout.take().unwrap(), &mut io::sink())?;
    proc.finish()?;
    if bytes == 0 || bytes % 2 != 0 {
        return Err("empty or invalid decoded audio".into());
    }
    let mut duration =
        (u128::from(bytes / 2) * 1_000_000 / u128::from(RATE)).min(u128::from(MAX_SAFE)) as u64;
    if let Some(declared) = as_us(&st["duration"]).filter(|n| *n > 0) {
        let start = as_us(&st["start_time"]).unwrap_or(0)
            - as_us(&info["format"]["start_time"]).unwrap_or(0);
        if let Some(end) = declared
            .checked_add(start)
            .and_then(|d| u64::try_from(d).ok())
            .filter(|d| *d > 0)
        {
            duration = duration.min(end);
        }
    }
    if duration == 0 {
        return Err("audio has zero playback duration".into());
    }
    Ok(duration)
}
const ENTRIES:&str="stream=codec_type,duration,start_time,width,height:stream_disposition=attached_pic:format=format_name,start_time";
fn inspect(job: Job) -> Result<()> {
    let vi = probe(&job.visual, ENTRIES, false)?;
    let v = stream(&vi, "video")?;
    let format = vi["format"]["format_name"].as_str().unwrap_or_default();
    let is_still = format.split(',').any(|x| {
        matches!(
            x,
            "image2" | "png_pipe" | "jpeg_pipe" | "webp_pipe" | "bmp_pipe" | "tiff_pipe"
        )
    });
    if job.image && !is_still {
        return Err("image mode requires a supported still image file".into());
    }
    if !job.image && (is_still || v["disposition"]["attached_pic"] == 1) {
        return Err("video mode requires moving picture stream, not attached album art".into());
    }
    let ai = if job.visual == job.audio {
        vi.clone()
    } else {
        probe(&job.audio, ENTRIES, false)?
    };
    let duration = audio_duration(&job.audio, &ai)?;
    if u128::from(duration) * u128::from(job.fps) < 1_000_000 {
        return Err("audio shorter than one project frame".into());
    }
    let frames = (u128::from(duration) * u128::from(job.fps)).div_ceil(1_000_000) as u64;
    // Use the render decoder's orientation, sample aspect ratio and PTS coverage.
    // This catches corrupt images, audio-only containers, and video too short for
    // its selected audio even when stream/format duration is absent or misleading.
    let (w, h) = crate::media::check_source(&job.visual, job.fps, job.image, frames - 1)?;
    fs::write(
        job.receipt,
        serde_json::to_vec(&json!({"durationUs":duration,"sourceWidth":w,"sourceHeight":h}))?,
    )?;
    Ok(())
}
pub fn internal(path: &Path) -> i32 {
    let work = (|| -> Result<()> { inspect(serde_json::from_str(&read_text(path, 1 << 20)?)?) })();
    match work {
        Ok(()) => 0,
        Err(e) => {
            message("validating", &e);
            1
        }
    }
}
pub fn run(args: &Args) -> Result<Value> {
    let output = PathBuf::from(args.req("output")?);
    if !output
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.ends_with(".versemotion.json"))
    {
        return Err("new project output must end in .versemotion.json".into());
    }
    let root = parent(&output).canonicalize()?;
    if !root.is_dir() {
        return Err("project output parent must be a directory".into());
    }
    let output = root.join(output.file_name().ok_or("project filename required")?);
    match fs::symlink_metadata(&output) {
        Ok(_) => return Err("project already exists; choose a new location".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let w = args.num("width")?.unwrap_or(1920);
    let h = args.num("height")?.unwrap_or(1080);
    let f = args.num("fps")?.unwrap_or(30);
    if w == 0
        || h == 0
        || w % 2 != 0
        || h % 2 != 0
        || w > 16384
        || h > 16384
        || w * h > 16_777_216
        || !(1..=240).contains(&f)
    {
        return Err(
            "project dimensions must be positive even numbers in CPU profile, fps 1–240".into(),
        );
    }
    let fps = f as u32;
    let (is_image, mut assets, audio_id, visual_id, kind) =
        match (args.opt("image"), args.opt("audio"), args.opt("video")) {
            (Some(_), Some(_), None) => (
                true,
                vec![
                    json!({"id":"cover","kind":"image","path":args.string("image")?}),
                    json!({"id":"track","kind":"audio","path":args.string("audio")?}),
                ],
                "track",
                "cover",
                "image",
            ),
            (None, None, Some(_)) => (
                false,
                vec![json!({"id":"clip","kind":"video","path":args.string("video")?})],
                "clip",
                "clip",
                "video",
            ),
            _ => return Err("choose either --image REL --audio REL or --video REL".into()),
        };
    let lrc = args.opt("lrc").is_some();
    if lrc {
        assets.push(json!({"id":"source-lyrics","kind":"audio","path":args.string("lrc")?}));
    }
    // Temporary asset reference for the LRC reuses the *same* schema/path confinement
    // used for media. Remove it before publication; the lyrics become document cues.
    let mut doc = json!({
        "schemaVersion":1,"title":args.string("title")?,"canvas":{"width":w,"height":h,"fps":fps},
        "durationUs":1,"assets":assets,"audioAssetId":audio_id,"lyricOffsetUs":0,
        "scenes":[{"id":"main","startUs":0,"endUs":1,"layers":[
          {"id":"background","type":kind,"assetId":visual_id,"fit":"cover"},
          {"id":"captions","type":"lyrics","x":w as f64*0.5,"y":h as f64*0.78,
           "fontFamily":"DejaVu Sans","fontSize":(h as f64*0.065).clamp(1.,4096.),
           "color":"#FFFFFF","opacity":1,"cues":[]}
        ]}]
    });
    let resolved = Project::from_document(doc.clone())?.resolve_assets(&root)?;
    if !resolved.missing.is_empty() {
        return Err(format!("missing local inputs: {}", json!(resolved.missing)).into());
    }
    let marker = args.opt("cancel-file").map(Path::new);
    check(marker)?;
    let scratch = Scratch::new(&root)?;
    let job = Job {
        visual: resolved.available[visual_id].clone(),
        audio: resolved.available[audio_id].clone(),
        image: is_image,
        fps,
        receipt: scratch.0.join("media.json"),
    };
    run_task(&scratch, &job, "--internal-create", marker)?;
    let media: Value = serde_json::from_str(&read_text(&job.receipt, 64 << 10)?)?;
    let dur = media["durationUs"]
        .as_u64()
        .ok_or("missing decoded duration")?;
    doc["durationUs"] = json!(dur);
    doc["scenes"][0]["endUs"] = json!(dur);
    if lrc {
        doc["assets"].as_array_mut().unwrap().pop();
    }
    let mut project = Project::from_document(doc)?;
    let mut diagnostics = vec![];
    if lrc {
        let text = read_text(&resolved.available["source-lyrics"], 16 << 20)?;
        let (revised, issues) = project.import_lrc_with_diagnostics("captions", &text)?;
        diagnostics = issues.into_iter().map(|d| d.to_string()).collect();
        project = revised;
    }
    if !project.resolve_assets(&root)?.missing.is_empty() {
        return Err("source disappeared during preparation".into());
    }
    let temp = scratch.0.join("project.json");
    fs::write(&temp, project.to_json())?;
    Project::load(&temp)?;
    check(marker)?;
    publish(&temp, &output, false)?;
    Ok(
        json!({"stage":"complete","output":output,"document":project.document(),"durationUs":dur,"sourceWidth":media["sourceWidth"],"sourceHeight":media["sourceHeight"],"diagnostics":diagnostics}),
    )
}
