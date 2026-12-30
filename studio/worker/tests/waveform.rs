use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!(
            "studio-waveform-test-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir(&p).unwrap();
        fs::create_dir(p.join("media")).unwrap();
        fs::write(
            p.join("project.versemotion.json"),
            include_str!("../../../docs/examples/first-cut.versemotion.json"),
        )
        .unwrap();
        Self(p)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn wav(path: &Path, impulse: bool) -> Vec<u8> {
    // One second of mono PCM, optionally with a short full-scale synthetic click.
    // No music or external assets.
    let n = 48_000u32;
    let mut v = Vec::new();
    v.extend(b"RIFF");
    v.extend((36 + n * 2).to_le_bytes());
    v.extend(b"WAVEfmt ");
    v.extend(16u32.to_le_bytes());
    v.extend(1u16.to_le_bytes());
    v.extend(1u16.to_le_bytes());
    v.extend(n.to_le_bytes());
    v.extend((n * 2).to_le_bytes());
    v.extend(2u16.to_le_bytes());
    v.extend(16u16.to_le_bytes());
    v.extend(b"data");
    v.extend((n * 2).to_le_bytes());
    for i in 0..n {
        let s = if impulse && i == 24_000 { 32767i16 } else { 0 };
        v.extend(s.to_le_bytes());
    }
    fs::write(path, &v).unwrap();
    v
}
fn cmd(f: &Fixture) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_versemotion-worker"));
    c.args(["analyze", "--project"])
        .arg(f.0.join("project.versemotion.json"))
        .arg("--cache-dir")
        .arg(f.0.join("cache"));
    c
}
fn analyze(f: &Fixture) -> Value {
    let r = cmd(f).output().unwrap();
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    serde_json::from_slice(&r.stdout).unwrap()
}
#[test]
fn selected_audio_waveform_silence_impulse_and_cache() {
    let f = Fixture::new();
    let path = f.0.join("media/track.wav");
    // Missing visual asset is intentional: analysis should only need selected audio.
    let silent = wav(&path, false);
    let a = analyze(&f);
    assert_eq!(a["sampleRate"], 48_000);
    assert_eq!(a["durationUs"], 1_000_000);
    assert_eq!(a["projectDurationUs"], 3_000_000);
    let p = a["peaks"].as_array().unwrap();
    assert_eq!(p.len(), 512);
    assert!(p.iter().all(|x| x.as_f64() == Some(0.)));
    assert_eq!(fs::read(&path).unwrap(), silent);
    let impulse = wav(&path, true);
    let a = analyze(&f);
    let peaks = a["peaks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap())
        .collect::<Vec<_>>();
    assert!(peaks
        .iter()
        .all(|&x| x.is_finite() && (0.0..=1.0).contains(&x)));
    assert!(
        peaks[83..89].iter().any(|&x| x > 0.9),
        "{:?}",
        &peaks[80..92]
    );
    assert!(peaks[171..].iter().all(|&x| x == 0.));
    assert_eq!(a["analysisCacheHit"], false);
    let warm = analyze(&f);
    assert_eq!(warm["analysisCacheHit"], true);
    assert_eq!(warm["peaks"], a["peaks"]);
    assert_eq!(fs::read(&path).unwrap(), impulse);
    let marker = f.0.join("cancel");
    fs::write(&marker, b"cancel").unwrap();
    let cancelled = cmd(&f).arg("--cancel-file").arg(marker).output().unwrap();
    assert_eq!(cancelled.status.code(), Some(130));
    assert!(cancelled.stdout.is_empty());
}
