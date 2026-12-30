use serde_json::json;
use std::{
    error::Error,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
pub type Result<T> = std::result::Result<T, Box<dyn Error>>;
pub fn stage(name: &str) {
    eprintln!("{}", json!({"stage":name}));
}
pub fn message(st: &str, e: &dyn std::fmt::Display) {
    eprintln!("{}", json!({"stage":st,"error":e.to_string()}));
}
pub static INTERRUPTED: AtomicBool = AtomicBool::new(false);
#[cfg(unix)]
extern "C" fn interrupted(_: libc::c_int) {
    INTERRUPTED.store(true, Ordering::Relaxed);
}
pub fn install_signals() {
    #[cfg(unix)]
    unsafe {
        libc::signal(libc::SIGINT, interrupted as *const () as libc::sighandler_t);
        libc::signal(
            libc::SIGTERM,
            interrupted as *const () as libc::sighandler_t,
        );
    }
}
pub fn cancelled(marker: Option<&Path>) -> Result<bool> {
    Ok(INTERRUPTED.load(Ordering::Relaxed)
        || marker.map(Path::try_exists).transpose()?.unwrap_or(false))
}
pub fn check(marker: Option<&Path>) -> Result<()> {
    if cancelled(marker)? {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}
pub fn parent(p: &Path) -> &Path {
    p.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}
pub fn read_text(p: &Path, max: u64) -> Result<String> {
    let mut buf = String::new();
    fs::File::open(p)?.take(max + 1).read_to_string(&mut buf)?;
    if buf.len() as u64 > max {
        return Err("document exceeds size budget".into());
    }
    Ok(buf)
}
/// A *new* private job directory on the destination filesystem: all failure paths
/// discard only our files, never a preexisting output.
pub struct Scratch(pub PathBuf);
impl Scratch {
    pub fn new(dir: &Path) -> Result<Self> {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        for n in 0..100 {
            let p = dir.join(format!(".versemotion-{}-{stamp:x}-{n}", std::process::id()));
            let mut b = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                b.mode(0o700);
            }
            match b.create(&p) {
                Ok(()) => return Ok(Self(p)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Err("cannot reserve job directory".into())
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
pub fn publish(temp: &Path, output: &Path, overwrite: bool) -> Result<()> {
    // FlushFileBuffers requires write access on Windows, even for a completed file.
    fs::OpenOptions::new().write(true).open(temp)?.sync_all()?;
    if overwrite {
        fs::rename(temp, output)?;
    } else {
        // create-if-absent atomically, not a race-prone exists()+rename().
        fs::hard_link(temp, output).map_err(|e| {
            io::Error::new(e.kind(), format!("cannot publish without overwriting: {e}"))
        })?;
    }
    Ok(())
}
pub fn same_file(a: &Path, b: &Path) -> Result<bool> {
    if a.canonicalize()? == b.canonicalize()? {
        return Ok(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let (x, y) = (a.metadata()?, b.metadata()?);
        return Ok(x.dev() == y.dev() && x.ino() == y.ino());
    }
    #[cfg(windows)]
    { return Ok(crate::windows_host::file_id(a)? == crate::windows_host::file_id(b)?); }
    #[cfg(not(any(unix, windows)))]
    Ok(false)
}
pub fn freeze(src: &Path, dest: &Path, marker: Option<&Path>) -> Result<()> {
    let mut input = fs::File::open(src)?;
    let before = input.metadata()?;
    if !before.is_file() {
        return Err("asset must be a regular file".into());
    }
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(dest)?;
    let mut buf = vec![0; 1 << 20];
    let mut left = before.len();
    while left > 0 {
        check(marker)?;
        let n = input.read(&mut buf[..left.min(1 << 20) as usize])?;
        if n == 0 {
            return Err("asset changed during snapshot".into());
        }
        out.write_all(&buf[..n])?;
        left -= n as u64;
    }
    let after = input.metadata()?;
    if before.len() != after.len() || before.modified()? != after.modified()? {
        return Err("asset changed during snapshot, retry".into());
    }
    Ok(())
}
/// Kill + reap on *all* error paths. Never let an FFmpeg writing to a closed pipe outlive a job.
pub struct Process {
    pub child: Child,
    log: Option<std::thread::JoinHandle<io::Result<Vec<u8>>>>,
}
impl Process {
    pub fn spawn(c: &mut Command) -> Result<Self> {
        let mut child = c.stderr(Stdio::piped()).spawn()?;
        let mut err = child.stderr.take().unwrap();
        let log = std::thread::spawn(move || {
            let mut tail = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = err.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                tail.extend_from_slice(&buf[..n]);
                if tail.len() > 8192 {
                    tail.drain(..tail.len() - 8192);
                }
            }
            Ok(tail)
        });
        Ok(Self {
            child,
            log: Some(log),
        })
    }
    pub fn finish(&mut self) -> Result<()> {
        let status = self.child.wait()?;
        let tail = self
            .log
            .take()
            .map(|h| h.join().unwrap_or(Ok(vec![])))
            .transpose()?
            .unwrap_or_default();
        if !status.success() {
            return Err(
                format!("media process {status}: {}", String::from_utf8_lossy(&tail)).into(),
            );
        }
        Ok(())
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub fn capture(c: &mut Command, max: u64) -> Result<Vec<u8>> {
    let mut p = Process::spawn(c.stdout(Stdio::piped()).stdin(Stdio::null()))?;
    let mut v = vec![];
    p.child
        .stdout
        .take()
        .unwrap()
        .take(max + 1)
        .read_to_end(&mut v)?;
    if v.len() as u64 > max {
        return Err("media metadata exceeds size budget".into());
    }
    p.finish()?;
    Ok(v)
}
pub const FORMATS:&str="mov,matroska,webm,avi,mpeg,mpegts,m4v,mp3,aac,ogg,flac,wav,aiff,image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe";
pub fn ffmpeg() -> Command {
    let mut c = Command::new("ffmpeg");
    c.args([
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-xerror",
        "-filter_threads",
        "1",
        "-filter_complex_threads",
        "1",
    ]);
    c
}
pub fn source(c: &mut Command, p: &Path) {
    c.args([
        "-threads",
        "2",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        FORMATS,
        "-i",
    ])
    .arg(p);
}
pub fn probe(p: &Path, entries: &str, count: bool) -> Result<serde_json::Value> {
    let mut c = Command::new("ffprobe");
    c.args([
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        FORMATS,
    ]);
    if count {
        c.arg("-count_frames");
    }
    c.args(["-show_entries", entries, "-of", "json", "-i"])
        .arg(p);
    Ok(serde_json::from_slice(&capture(&mut c, 1 << 20)?)?)
}
