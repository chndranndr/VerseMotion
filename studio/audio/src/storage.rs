//! A cache entry becomes visible only after both PCM and its feature index exist.
use super::{
    dsp::{Features, BIN, HOP},
    Peak,
};
use std::{
    fs::{self, File},
    io::{self, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicU64, Ordering},
};
pub(crate) const PCM: &str = "analysis.f32";
const INDEX: &str = "features.bin";
const MAGIC: &[u8; 8] = b"VMAUD001";
const CONFIG:&str="VerseMotion-Audio:1;mono:f32le:48000;aresample:async=1:first_pts=0:min_hard_comp=0.001;hann2048:hop512:40-180Hz:normalizedP95:floor0.001;peaks256;wave128:800ms";
fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg.into())
}

pub(crate) struct Scratch(pub PathBuf);
impl Scratch {
    pub fn new(parent: &Path) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        for _ in 0..4096 {
            let route = parent.join(format!(
                ".versemotion-audio-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&route) {
                Ok(()) => return Ok(Self(route)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "no new scratch directory available",
        ))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn fingerprint(path: &Path, stream: u32) -> io::Result<String> {
    // SHA256 from the same FFmpeg toolchain used to decode; no extra executable/dependency.
    let ver = Command::new("ffmpeg").arg("-version").output()?;
    if !ver.status.success() {
        return Err(invalid("ffmpeg -version failed"));
    }
    let mut source = BufReader::new(File::open(path)?);
    let mut proc = Command::new("ffmpeg")
        .args([
            "-nostdin", "-v", "quiet", "-f", "data", "-i", "pipe:0", "-map", "0:0", "-c", "copy",
            "-f", "hash", "-hash", "sha256", "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut stdin = proc.stdin.take().unwrap();
    let copied = (|| -> io::Result<()> {
        writeln!(
            stdin,
            "{CONFIG};stream:{stream};ffmpeg-version-bytes:{}",
            ver.stdout.len()
        )?;
        stdin.write_all(&ver.stdout)?;
        io::copy(&mut source, &mut stdin)?;
        Ok(())
    })();
    drop(stdin);
    let result = proc.wait_with_output()?;
    copied?;
    let text =
        std::str::from_utf8(&result.stdout).map_err(|_| invalid("invalid content fingerprint"))?;
    let digest = text
        .trim()
        .strip_prefix("SHA256=")
        .ok_or_else(|| invalid("missing FFmpeg SHA256 fingerprint"))?;
    if !result.status.success()
        || digest.len() != 64
        || !digest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(invalid("FFmpeg SHA256 fingerprint failed"));
    }
    Ok(format!("vm-audio-v1-{digest}"))
}
pub(crate) fn decode(source: &Path, stream: u32, out: &Path) -> io::Result<()> {
    decode_bounded(source, stream, out, None)
}
pub(crate) fn decode_bounded(source: &Path, stream: u32, out: &Path, limit: Option<u64>) -> io::Result<()> {
    let file = File::create_new(out)?;
    let mut filter = String::from("aresample=48000:async=1:first_pts=0:min_hard_comp=0.001");
    if let Some(n) = limit {
        // One diagnostic sample beyond the limit distinguishes truncation from exact fit.
        filter.push_str(&format!(",atrim=end_sample={}", n.checked_add(1).ok_or_else(|| invalid("sample limit overflow"))?));
    }
    // Normal FFmpeg input timestamp normalization rebases container.start_time to zero.
    // first_pts/async fill initial and internal PTS gaps, trim overlap, and do not stretch.
    let mut child=Command::new("ffmpeg").args(["-nostdin","-nostats","-hide_banner","-loglevel","error","-xerror",
        "-protocol_whitelist","file,pipe","-format_whitelist","aac,ac3,aiff,alaw,ape,asf,avi,caf,eac3,flac,flv,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,mpeg,mpegts,ogg,wav,w64,wv",
        "-threads","1","-filter_threads","1","-i"]).arg(source)
        .args(["-map",&format!("0:a:{stream}"),"-vn","-sn","-dn","-af",&filter,"-ac","1","-ar","48000","-c:a","pcm_f32le","-f","f32le","pipe:1"])
        .stdin(Stdio::null()).stdout(Stdio::from(file)).stderr(Stdio::piped()).spawn()?;
    // Drain stderr even after the reporting cap so a noisy failed decode cannot deadlock.
    let mut stderr = child.stderr.take().unwrap();
    let mut msg = Vec::with_capacity(8192);
    let drained = (|| -> io::Result<()> {
        (&mut stderr).take(8192).read_to_end(&mut msg)?;
        io::copy(&mut stderr, &mut io::sink())?;
        Ok(())
    })();
    drop(stderr);
    let status = child.wait()?;
    drained?;
    if !status.success() {
        return Err(invalid(format!(
            "FFmpeg could not decode {} audio stream {} ({}): {}",
            source.display(),
            stream,
            status,
            String::from_utf8_lossy(&msg).trim()
        )));
    }
    Ok(())
}
pub(crate) fn write(dir: &Path, f: &Features) -> io::Result<()> {
    let mut w = BufWriter::new(File::create_new(dir.join(INDEX))?);
    w.write_all(MAGIC)?;
    w.write_all(&f.n.to_le_bytes())?;
    for p in &f.peaks {
        w.write_all(&p.min.to_le_bytes())?;
        w.write_all(&p.max.to_le_bytes())?;
    }
    for b in &f.bass {
        w.write_all(&b.to_le_bytes())?;
    }
    w.flush()?;
    Ok(())
}
pub(crate) fn load(dir: &Path) -> io::Result<Features> {
    let index = File::open(dir.join(INDEX))?;
    let len = index.metadata()?.len();
    let mut r = BufReader::new(index);
    let mut b = [0u8; 8];
    r.read_exact(&mut b)?;
    if &b != MAGIC {
        return Err(invalid("unknown audio cache version"));
    }
    r.read_exact(&mut b)?;
    let n = u64::from_le_bytes(b);
    if n == 0 || Some((fs::metadata(dir.join(PCM))?).len()) != n.checked_mul(4) {
        return Err(invalid("truncated audio cache PCM"));
    }
    let p = n.div_ceil(BIN as u64);
    let e = n.div_ceil(HOP as u64) + 1;
    if len != 16 + p * 8 + e * 4 || usize::try_from(p).is_err() || usize::try_from(e).is_err() {
        return Err(invalid("truncated audio cache index"));
    }
    let mut read = || -> io::Result<f32> {
        let mut b = [0u8; 4];
        r.read_exact(&mut b)?;
        Ok(f32::from_le_bytes(b))
    };
    let mut peaks = Vec::with_capacity(p as usize);
    for _ in 0..p {
        let lo = read()?;
        let hi = read()?;
        if !(lo >= -1. && hi <= 1. && lo <= hi) {
            return Err(invalid("bad cached peak"));
        }
        peaks.push(Peak { min: lo, max: hi });
    }
    let mut bass = Vec::with_capacity(e as usize);
    for _ in 0..e {
        let v = read()?;
        if !v.is_finite() || v < 0. {
            return Err(invalid("bad cached envelope"));
        }
        bass.push(v);
    }
    Ok(Features { n, peaks, bass })
}
