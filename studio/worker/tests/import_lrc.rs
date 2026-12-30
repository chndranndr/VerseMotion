use serde_json::Value;
use std::{
    fs,
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let t = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!("studio-lrc-test-{}-{t}", std::process::id()));
        fs::create_dir(&p).unwrap();
        fs::write(
            p.join("original.json"),
            include_str!("../../../docs/examples/first-cut.versemotion.json"),
        )
        .unwrap();
        Self(p)
    }
    fn import(&self, src: &str) -> std::process::Output {
        let lrc = self.0.join("source.lrc");
        fs::write(&lrc, src).unwrap();
        Command::new(env!("CARGO_BIN_EXE_versemotion-worker"))
            .args(["import-lrc", "--project"])
            .arg(self.0.join("original.json"))
            .args(["--layer", "captions", "--lrc"])
            .arg(lrc)
            .arg("--output")
            .arg(self.0.join("new.json"))
            .output()
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn retains_valid_rows_and_diagnoses_malformed() {
    let f = Fixture::new();
    let r = f.import("[00:00.00]First\nbroken row\n[00:01.50]Second");
    assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
    let result: Value = serde_json::from_slice(&r.stdout).unwrap();
    assert_eq!(result["diagnostics"].as_array().unwrap().len(), 1);
    assert!(result["diagnostics"][0]
        .as_str()
        .unwrap()
        .contains("lrc.line[2]"));
    let cues = result["document"]["scenes"][0]["layers"][2]["cues"]
        .as_array()
        .unwrap();
    assert_eq!(cues.len(), 2);
    assert_eq!(cues[1]["startUs"], 1_500_000);
    let saved: Value = serde_json::from_slice(&fs::read(f.0.join("new.json")).unwrap()).unwrap();
    assert_eq!(saved, result["document"]);
    assert_eq!(
        fs::read_to_string(f.0.join("original.json")).unwrap(),
        include_str!("../../../docs/examples/first-cut.versemotion.json")
    );
}
#[test]
fn all_bad_and_ambiguous_imports_not_published() {
    let f = Fixture::new();
    for src in [
        "broken row",
        "[00:01.00]A\n[00:01.00]B",
        "[00:03.00]Too late",
    ] {
        let r = f.import(src);
        assert!(!r.status.success());
        assert!(!f.0.join("new.json").exists());
    }
}

#[test]
fn overwrite_refuses_a_hard_link_to_the_imported_lyrics() {
    let f = Fixture::new();
    let src = f.0.join("source.lrc");
    let dest = f.0.join("hard-linked-lyrics.json");
    fs::write(&src, "[00:00.00]Protected").unwrap();
    fs::hard_link(&src, &dest).unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_versemotion-worker"))
        .args(["import-lrc", "--project"]).arg(f.0.join("original.json"))
        .args(["--layer", "captions", "--lrc"]).arg(&src)
        .arg("--output").arg(&dest).arg("--overwrite").output().unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("refusing to overwrite imported lyrics"));
    assert_eq!(fs::read(&dest).unwrap(), b"[00:00.00]Protected");
    assert_eq!(fs::read(&src).unwrap(), b"[00:00.00]Protected");
}
