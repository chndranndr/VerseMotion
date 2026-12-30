use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};
struct Dir(PathBuf);
impl Dir {
    fn new() -> Self {
        let t = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!("studio-new-{}-{t}", std::process::id()));
        fs::create_dir(&p).unwrap();
        fs::create_dir(p.join("media")).unwrap();
        Self(p)
    }
    fn file(&self, p: &str) -> PathBuf {
        self.0.join(p)
    }
    fn new_project(&self, out: &str, options: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_versemotion-worker"))
            .arg("new")
            .arg("--output")
            .arg(self.file(out))
            .args([
                "--title",
                "Synthetic テスト",
                "--width",
                "160",
                "--height",
                "90",
                "--fps",
                "30",
            ])
            .args(options)
            .output()
            .unwrap()
    }
    fn inspect(&self, out: &str) -> Value {
        let r = Command::new(env!("CARGO_BIN_EXE_versemotion-worker"))
            .args(["inspect", "--project"])
            .arg(self.file(out))
            .output()
            .unwrap();
        success(r)
    }
}
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn ff(options: &[&str], out: &Path) {
    let r = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-nostdin",
            "-filter_threads",
            "1",
            "-threads",
            "1",
        ])
        .args(options)
        .arg(out)
        .output()
        .unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
}
fn success(r: Output) -> Value {
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    serde_json::from_slice(&r.stdout).unwrap()
}
fn failed(r: Output) {
    assert!(
        !r.status.success(),
        "unexpected success: {}",
        String::from_utf8_lossy(&r.stdout)
    );
}
#[test]
fn image_audio_actual_duration_and_tolerant_lrc() {
    let d = Dir::new();
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=160x90",
            "-frames:v",
            "1",
            "-threads:v",
            "1",
        ],
        &d.file("media/image.png"),
    );
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            "1.25",
        ],
        &d.file("media/audio.wav"),
    );
    fs::write(
        d.file("media/timing.lrc"),
        "[00:00.00]A\nuntimed\n[00:00.85]B",
    )
    .unwrap();
    let args = [
        "--image",
        "media/image.png",
        "--audio",
        "media/audio.wav",
        "--lrc",
        "media/timing.lrc",
    ];
    let a = success(d.new_project("new.versemotion.json", &args));
    assert_eq!(a["durationUs"], 1_250_000);
    assert_eq!(a["sourceWidth"], 160);
    assert_eq!(a["document"]["assets"].as_array().unwrap().len(), 2);
    assert_eq!(a["document"]["audioAssetId"], "track");
    assert_eq!(a["diagnostics"].as_array().unwrap().len(), 1);
    assert_eq!(
        a["document"]["scenes"][0]["layers"][1]["cues"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(d.inspect("new.versemotion.json")["totalFrames"], 38);
    let old = fs::read(d.file("new.versemotion.json")).unwrap();
    failed(d.new_project("new.versemotion.json", &args));
    assert_eq!(fs::read(d.file("new.versemotion.json")).unwrap(), old);
}
#[test]
fn embedded_audio_and_video_duration_cover_last_frame() {
    let d = Dir::new();
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=30",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono",
            "-t",
            "1",
            "-c:v",
            "libx264",
            "-threads:v",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
        ],
        &d.file("media/clip.mp4"),
    );
    let clip = d.file("media/clip.mp4");
    let rotated = d.file("media/rotated.mp4");
    let r = Command::new("ffmpeg")
        .args(["-v", "error", "-display_rotation:v:0", "90", "-i"])
        .arg(&clip)
        .args(["-map", "0", "-c", "copy"])
        .arg(&rotated)
        .output()
        .unwrap();
    if !r.status.success() {
        ff(
            &[
                "-y",
                "-i",
                clip.to_str().unwrap(),
                "-map",
                "0",
                "-c",
                "copy",
                "-metadata:s:v:0",
                "rotate=90",
            ],
            &rotated,
        );
    }
    let p = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream_side_data=rotation",
            "-of",
            "json",
        ])
        .arg(&rotated)
        .output()
        .unwrap();
    let info: Value = serde_json::from_slice(&p.stdout).unwrap();
    assert_eq!(
        info["streams"][0]["side_data_list"][0]["rotation"], 90,
        "rotation fixture must actually contain display metadata"
    );
    let a = success(d.new_project("video.versemotion.json", &["--video", "media/rotated.mp4"]));
    assert_eq!(a["durationUs"], 1_000_000);
    assert_eq!(a["document"]["assets"].as_array().unwrap().len(), 1);
    assert_eq!(a["document"]["audioAssetId"], "clip");
    assert_eq!(a["document"]["scenes"][0]["layers"][0]["type"], "video");
    assert_eq!(
        a["document"]["scenes"][0]["layers"][1]["cues"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
    // FFmpeg applies display rotation before reporting dimensions.
    assert_eq!(a["sourceWidth"], 90);
    assert_eq!(a["sourceHeight"], 160);
    assert_eq!(d.inspect("video.versemotion.json")["totalFrames"], 30);
}
#[test]
fn absent_streams_unsafe_paths_and_short_audio_fail_closed() {
    let d = Dir::new();
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=160x90",
            "-frames:v",
            "1",
            "-threads:v",
            "1",
        ],
        &d.file("media/image.png"),
    );
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono",
            "-t",
            "0.005",
        ],
        &d.file("media/short.wav"),
    );
    ff(
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=160x90:rate=30",
            "-t",
            "1",
            "-c:v",
            "libx264",
            "-threads:v",
            "1",
        ],
        &d.file("media/silent.mp4"),
    );
    for options in [
        vec!["--image", "media/image.png", "--audio", "media/short.wav"],
        vec!["--video", "media/silent.mp4"],
        vec!["--video", "media/image.png"],
        vec!["--video", "../not-inside.mp4"],
        vec![
            "--image",
            "media/image.png",
            "--audio",
            "media/short.wav",
            "--video",
            "media/silent.mp4",
        ],
    ] {
        failed(d.new_project("bad.versemotion.json", &options));
        assert!(!d.file("bad.versemotion.json").exists());
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc/passwd", d.file("media/escape.mp4")).unwrap();
        failed(d.new_project("bad.versemotion.json", &["--video", "media/escape.mp4"]));
        assert!(!d.file("bad.versemotion.json").exists());
    }
}
