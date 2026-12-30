use crate::util::*;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{ChildStdout, Stdio},
};
use versemotion_core::{Canvas, DrawCommand, FramePlan};
use versemotion_draw::MediaFrame;

const MAX_PIXELS: u64 = 16_777_216;
fn field_f64(v: &Value, k: &str) -> Option<f64> {
    v.get(k)?.as_str()?.parse().ok()
}
// PAM records carry post-orientation, square-pixel dimensions *per frame*. No guess
// based on coded width/height or pre-rotation metadata and no loss of alpha.
struct Reader {
    p: Process,
    stream: BufReader<ChildStdout>,
    next: u64,
    is_image: bool,
}
impl Reader {
    fn open(path: &Path, frame: u64, fps: u32, image: bool) -> Result<Self> {
        let info = probe(
            path,
            "stream=codec_type,width,height,sample_aspect_ratio,start_time:format=start_time",
            false,
        )?;
        let st = info["streams"]
            .as_array()
            .and_then(|ss| ss.iter().find(|s| s["codec_type"] == "video"))
            .ok_or("no visual stream")?;
        let w = st["width"].as_u64().ok_or("no video width")?;
        let h = st["height"].as_u64().ok_or("no video height")?;
        let sar = st["sample_aspect_ratio"]
            .as_str()
            .and_then(|s| s.split_once(':'))
            .and_then(|(n, d)| Some((n.parse::<f64>().ok()?, d.parse::<f64>().ok()?)))
            .filter(|(n, d)| *n > 0. && *d > 0.)
            .map_or(1., |(n, d)| n / d);
        if w == 0
            || h == 0
            || w.saturating_mul(h) > MAX_PIXELS
            || (w * h) as f64 * sar > MAX_PIXELS as f64
        {
            return Err("decoded image exceeds pixel budget".into());
        }
        if !image {
            let start = field_f64(st, "start_time").unwrap_or(0.)
                - field_f64(&info["format"], "start_time").unwrap_or(0.);
            if start > frame as f64 / fps as f64 + 0.000001 {
                return Err(
                    "requested time precedes the first video presentation timestamp".into(),
                );
            }
        }
        let mut c = ffmpeg();
        c.args(["-copyts", "-start_at_zero"]);
        source(&mut c, path);
        let mut vf = String::new();
        if !image {
            // Map each input presentation timestamp UP to the first output tick
            // at/after it. Thus output n takes the last source PTS <= n/fps
            // (not the nearest or the nominal-rate frame number). Do not extend EOF.
            vf = format!(
                "fps=fps={fps}:start_time=0:round=up:eof_action=pass,trim=start_frame={frame},"
            );
        }
        vf.push_str("scale=w='max(1,round(iw*if(gt(sar,0),sar,1)))':h=ih:flags=bilinear,setsar=1");
        c.args([
            "-map",
            "0:v:0",
            "-an",
            "-sn",
            "-dn",
            "-vf",
            &vf,
            "-fps_mode",
            "passthrough",
        ]);
        if image {
            c.args(["-frames:v", "1"]);
        }
        c.args([
            "-threads:v",
            "1",
            "-vcodec",
            "pam",
            "-pix_fmt",
            "rgba",
            "-f",
            "image2pipe",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
        let mut p = Process::spawn(&mut c)?;
        let stream = BufReader::new(p.child.stdout.take().unwrap());
        Ok(Self {
            p,
            stream,
            next: frame,
            is_image: image,
        })
    }
    fn read(&mut self) -> Result<MediaFrame> {
        let mut header = String::new();
        let mut w = 0u32;
        let mut h = 0u32;
        let mut depth = 0;
        let mut maxval = 0;
        loop {
            let pos = header.len();
            if self.stream.read_line(&mut header)? == 0 {
                self.p.finish()?;
                return Err("video has no source frame covering requested project time".into());
            }
            if header.len() > 1024 {
                return Err("invalid PAM header".into());
            }
            let l = header[pos..].trim_end();
            if pos == 0 && l != "P7" {
                return Err("invalid PAM magic".into());
            }
            if l == "ENDHDR" {
                break;
            }
            if let Some((k, v)) = l.split_once(' ') {
                match k {
                    "WIDTH" => w = v.parse()?,
                    "HEIGHT" => h = v.parse()?,
                    "DEPTH" => depth = v.parse::<u32>()?,
                    "MAXVAL" => maxval = v.parse::<u32>()?,
                    _ => {}
                }
            }
        }
        let pixels = u64::from(w) * u64::from(h);
        if pixels == 0 || pixels > MAX_PIXELS || depth != 4 || maxval != 255 {
            return Err("invalid decoded geometry/channel layout".into());
        }
        let mut rgba = vec![0; (pixels * 4) as usize];
        self.stream.read_exact(&mut rgba)?;
        self.next += 1;
        if self.is_image {
            self.p.finish()?;
        }
        Ok(MediaFrame {
            width: w,
            height: h,
            rgba,
        })
    }
}
/// Validate visual decodability, including orientation and exact last-frame coverage.
pub(crate) fn check_source(path: &Path, fps: u32, image: bool, last: u64) -> Result<(u32, u32)> {
    let first = Reader::open(path, 0, fps, image)?.read()?;
    let size = (first.width, first.height);
    drop(first);
    if !image && last > 0 {
        Reader::open(path, last, fps, false)?.read()?;
    }
    Ok(size)
}

pub struct Inputs {
    pub frames: BTreeMap<String, MediaFrame>,
    readers: BTreeMap<String, Reader>,
    fps: u32,
}
impl Inputs {
    pub fn new(fps: u32) -> Self {
        Self {
            frames: BTreeMap::new(),
            readers: BTreeMap::new(),
            fps,
        }
    }
    /// Random seeks discard video decoders; only caller-verified immutable static
    /// assets survive. Never reuse a cursor after a skipped or backwards frame.
    pub fn begin_seek(&mut self, fps: u32, keep: &BTreeSet<String>) {
        self.fps = fps;
        self.readers.clear();
        self.frames.retain(|id, _| keep.contains(id));
    }
    pub fn end_seek(&mut self) {
        self.readers.clear(); // reaps risk-free random-access video subprocesses
    }
    pub fn prepare(&mut self, plan: &FramePlan, paths: &BTreeMap<String, PathBuf>) -> Result<()> {
        let needs = plan
            .commands
            .iter()
            .filter_map(|cmd| match cmd {
                DrawCommand::Image { asset_id, .. } => Some((asset_id.clone(), true)),
                DrawCommand::Video { asset_id, .. } => Some((asset_id.clone(), false)),
                _ => None,
            })
            .collect::<BTreeSet<_>>();
        if needs.len() > 12 || needs.iter().filter(|(_, image)| !*image).count() > 4 {
            return Err("active media layers exceed CPU worker resource budget".into());
        }
        self.frames
            .retain(|k, _| needs.iter().any(|(id, _)| id == k));
        self.readers
            .retain(|k, _| needs.contains(&(k.clone(), false)));
        for (id, image) in needs {
            if image && self.frames.contains_key(&id) {
                continue;
            }
            let p = &paths[&id];
            let frame = if image {
                Reader::open(p, plan.frame, self.fps, true)?.read()?
            } else {
                if !self.readers.contains_key(&id) {
                    self.readers
                        .insert(id.clone(), Reader::open(p, plan.frame, self.fps, false)?);
                }
                let r = self.readers.get_mut(&id).unwrap();
                if r.next != plan.frame {
                    return Err("video reader lost project clock".into());
                }
                r.read()?
            };
            self.frames.insert(id, frame);
            if self
                .frames
                .values()
                .map(|f| f.rgba.len() as u64)
                .sum::<u64>()
                > 256 << 20
            {
                return Err("active decoded layers exceed 256 MiB".into());
            }
        }
        Ok(())
    }
}
const RATE: u64 = 48_000;
pub fn samples(a: u64, b: u64, fps: u32, duration: u64) -> Result<(u64, u64)> {
    let f = u128::from(fps);
    let r = u128::from(RATE);
    let start = (u128::from(a) * r).div_ceil(f);
    let end = (u128::from(b) * r)
        .div_ceil(f)
        .min((u128::from(duration) * r).div_ceil(1_000_000));
    if end <= start {
        return Err("selected interval contains no audio samples".into());
    }
    Ok((start.try_into()?, end.try_into()?))
}
pub struct Encoder {
    proc: Process,
}
impl Encoder {
    pub fn open(canvas: Canvas, audio: &Path, a: u64, b: u64, out: &Path) -> Result<Self> {
        let mut c = ffmpeg();
        c.args([
            "-copyts",
            "-start_at_zero",
            "-f",
            "rawvideo",
            "-pixel_format",
            "rgba",
            "-video_size",
            &format!("{}x{}", canvas.width, canvas.height),
            "-framerate",
            &canvas.fps.to_string(),
            "-i",
            "pipe:0",
        ]);
        source(&mut c, audio);
        // Keep source channels. Align to container time, insert any leading silence,
        // trim in 48-kHz samples (not rounded milliseconds), and rebase the proof.
        c.args(["-map","0:v:0","-map","1:a:0","-af",&format!("aresample=48000:async=1:first_pts=0,atrim=start_sample={a}:end_sample={b},asetpts=PTS-STARTPTS"),
            "-vf","scale=out_color_matrix=bt709:out_range=tv,format=yuv420p","-c:v","libx264","-threads:v","2","-preset","veryfast","-crf","18","-colorspace","bt709","-color_range","tv","-color_primaries","bt709","-color_trc","iec61966-2-1",
            "-c:a","aac","-ar","48000","-b:a","160k","-movie_timescale","48000","-movflags","+faststart","-f","mp4","-n"]).arg(out).stdin(Stdio::piped()).stdout(Stdio::null());
        Ok(Self {
            proc: Process::spawn(&mut c)?,
        })
    }
    pub fn frame(&mut self, rgba: &[u8]) -> Result<()> {
        if let Err(e) = self.proc.child.stdin.as_mut().unwrap().write_all(rgba) {
            self.proc.child.stdin.take();
            self.proc.finish()?;
            return Err(e.into());
        }
        Ok(())
    }
    pub fn finish(&mut self) -> Result<()> {
        self.proc.child.stdin.take();
        self.proc.finish()
    }
}
pub fn verify(out: &Path, canvas: Canvas, n: u64, audio_samples: u64) -> Result<Value> {
    let data=probe(out,"stream=codec_type,codec_name,width,height,avg_frame_rate,pix_fmt,nb_read_frames,time_base,duration_ts,start_time,sample_rate:format=duration",true)?;
    let ss = data["streams"].as_array().ok_or("no output streams")?;
    let v = ss
        .iter()
        .find(|s| s["codec_type"] == "video")
        .ok_or("missing video")?;
    let a = ss
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .ok_or("missing audio")?;
    if ss.len() != 2
        || v["codec_name"] != "h264"
        || a["codec_name"] != "aac"
        || v["width"] != canvas.width
        || v["height"] != canvas.height
        || v["pix_fmt"] != "yuv420p"
        || v["nb_read_frames"].as_str() != Some(&n.to_string())
        || v["avg_frame_rate"] != format!("{}/1", canvas.fps)
    {
        return Err(format!("output video verification failed: {v}").into());
    }
    if a["time_base"] != "1/48000"
        || a["sample_rate"] != "48000"
        || a["duration_ts"]
            .as_u64()
            .is_none_or(|d| d.abs_diff(audio_samples) > 1)
        || [a, v]
            .iter()
            .any(|s| field_f64(s, "start_time").is_none_or(|z| z.abs() > 1e-6))
    {
        return Err(format!(
            "output timing verification failed: wanted {audio_samples} samples from zero, got {a}"
        )
        .into());
    }
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cut_times() {
        assert_eq!(samples(30, 60, 30, 3_000_000).unwrap(), (48000, 96000));
        assert_eq!(samples(1, 2, 30, 40_001).unwrap(), (1600, 1921));
    }
}
