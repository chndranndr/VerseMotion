use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};
use versemotion_core::*;

fn doc() -> Value {
    serde_json::from_str(include_str!(
        "../../../docs/examples/first-cut.versemotion.json"
    ))
    .unwrap()
}
fn first() -> Project {
    Project::from_document(doc()).unwrap()
}
fn lyric(p: &FramePlan) -> Option<(&str, f32)> {
    p.commands.iter().find_map(|c| match c {
        DrawCommand::Lyrics { text, opacity, .. } => Some((text.as_str(), *opacity)),
        _ => None,
    })
}
#[test]
fn freeze_order_fades_and_random_access() {
    let p = first();
    let frames: Vec<_> = (0..p.total_frames())
        .map(|n| p.evaluate_frame(n, 0.5).unwrap())
        .collect();
    assert_eq!(p.total_frames(), 90);
    for (n, caption, alpha) in [
        (89, "Second cue", 1.),
        (3, "First frame", 0.5),
        (45, "Second cue", 1.),
        (44, "First frame", 1.),
        (6, "First frame", 1.),
    ] {
        let f = p.evaluate_frame(n, 0.5).unwrap();
        assert_eq!(f, frames[n as usize]);
        assert_eq!(lyric(&f), Some((caption, alpha)));
        assert!(
            matches!(&f.commands[..],[DrawCommand::Image{asset_id,fit:Fit::Cover},DrawCommand::BassPulse{scale,..},DrawCommand::Lyrics{..}] if asset_id=="cover" && (*scale-1.11).abs()<1e-6)
        );
    }
    assert!(p.evaluate_frame(90, 0.5).is_err());
    assert!(p.evaluate_frame(0, f32::NAN).is_err());
    assert!(p.validate_range(30, 60).is_ok());
    for (a, b) in [(30, 30), (60, 30), (0, 91)] {
        assert!(p.validate_range(a, b).is_err())
    }
}
#[test]
fn fractional_project_and_nonzero_scene_timing_are_never_rounded_early() {
    let mut d = doc();
    d["durationUs"] = json!(3_000_001);
    d["scenes"][0]["startUs"] = json!(33_334);
    d["scenes"][0]["endUs"] = json!(3_000_000);
    let p = Project::from_document(d).unwrap();
    assert_eq!(p.total_frames(), 91);
    assert!(p.evaluate_frame(1, 0.).unwrap().commands.is_empty());
    assert_eq!(
        lyric(&p.evaluate_frame(46, 0.).unwrap()).unwrap().0,
        "First frame"
    );
    assert_eq!(
        lyric(&p.evaluate_frame(47, 0.).unwrap()).unwrap().0,
        "Second cue"
    );
    assert!(p.evaluate_frame(90, 0.).unwrap().commands.is_empty());
}
#[test]
fn editing_one_cue_is_not_a_global_offset() {
    let old = first();
    let mut d = old.document().clone();
    d["scenes"][0]["layers"][2]["cues"][1]["startUs"] = json!(1_700_000);
    let new = Project::from_document(d).unwrap();
    for frame in 45..51 {
        assert_eq!(lyric(&new.evaluate_frame(frame, 0.).unwrap()), None)
    }
    assert_eq!(
        lyric(&new.evaluate_frame(51, 0.).unwrap()).unwrap().0,
        "Second cue"
    );
    assert_eq!(
        lyric(&old.evaluate_frame(45, 0.).unwrap()).unwrap().0,
        "Second cue"
    );
    assert_eq!(
        lyric(&new.evaluate_frame(44, 0.).unwrap()).unwrap().0,
        "First frame"
    );
}
#[test]
fn global_offset_is_signed_clipped_once_and_non_destructive() {
    for (offset, cases) in [
        (
            200_000,
            vec![
                (5, None),
                (6, Some("First frame")),
                (50, Some("First frame")),
                (51, Some("Second cue")),
            ],
        ),
        (
            -200_000,
            vec![
                (0, Some("First frame")),
                (38, Some("First frame")),
                (39, Some("Second cue")),
                (83, Some("Second cue")),
                (84, None),
            ],
        ),
        (4_000_000, vec![(0, None), (89, None)]),
    ] {
        let mut d = doc();
        d["lyricOffsetUs"] = json!(offset);
        let orig = d.clone();
        let p = Project::from_document(d).unwrap();
        for (n, expected) in cases {
            assert_eq!(
                lyric(&p.evaluate_frame(n, 0.).unwrap()).map(|v| v.0),
                expected
            )
        }
        let p = Project::from_json(&p.to_json()).unwrap();
        assert_eq!(p.document(), &orig);
    }
}
#[test]
fn errors_locate_the_field_not_a_generic_layer() {
    for (selector, val, path) in [
        ("/schemaVersion", json!(2), "$.schemaVersion"),
        ("/canvas/fps", json!(0), "$.canvas.fps"),
        ("/title", json!(" "), "$.title"),
        (
            "/assets/0/path",
            json!("a/../../secret"),
            "$.assets[0].path",
        ),
        ("/assets/1/id", json!("cover"), "$.assets[1].id"),
        ("/audioAssetId", json!("cover"), "$.audioAssetId"),
        (
            "/scenes/0/layers/0/assetId",
            json!("track"),
            "$.scenes[0].layers[0].assetId",
        ),
        (
            "/scenes/0/layers/2/id",
            json!("pulse"),
            "$.scenes[0].layers[2].id",
        ),
        (
            "/scenes/0/layers/1/type",
            json!("future"),
            "$.scenes[0].layers[1].type",
        ),
        (
            "/scenes/0/layers/2/cues/1/startUs",
            json!(1499999),
            "$.scenes[0].layers[2].cues[1].startUs",
        ),
        (
            "/scenes/0/layers/2/cues/1/endUs",
            json!(1500000),
            "$.scenes[0].layers[2].cues[1].endUs",
        ),
        (
            "/scenes/0/layers/2/keyframes/1/timeUs",
            json!(0),
            "$.scenes[0].layers[2].keyframes[1].timeUs",
        ),
        (
            "/scenes/0/layers/2/keyframes/1/value",
            json!(1.000000000001),
            "$.scenes[0].layers[2].keyframes[1].value",
        ),
        (
            "/scenes/0/layers/2/color",
            json!("#abcde☃"),
            "$.scenes[0].layers[2].color",
        ),
        (
            "/lyricOffsetUs",
            json!(-9007199254740992i64),
            "$.lyricOffsetUs",
        ),
        ("/durationUs", json!(1.5), "$.durationUs"),
    ] {
        let mut d = doc();
        *d.pointer_mut(selector).unwrap() = val;
        assert_eq!(Project::from_document(d).unwrap_err().path, path);
    }
}
static N: AtomicUsize = AtomicUsize::new(0);
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "versemotion-core-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn safely_resolve_and_relink_without_mutating_original_or_other_edits() {
    let tmp = Temp::new();
    let root = &tmp.0;
    let p = first();
    assert_eq!(p.resolve_assets(root).unwrap().missing.len(), 2);
    fs::write(root.join("réal cover.png"), b"local fixture").unwrap();
    let p2 = p.relink("cover", "réal cover.png", root).unwrap();
    let r = p2.resolve_assets(root).unwrap();
    assert_eq!(
        r.available["cover"],
        fs::canonicalize(root.join("réal cover.png")).unwrap()
    );
    assert_eq!(r.missing["track"], PathBuf::from("media/track.wav"));
    assert_eq!(p.assets()[0].path, "media/cover.png");
    assert_eq!(p2.document()["scenes"], p.document()["scenes"]);
    for bad in [
        "/etc/passwd",
        "../out",
        "C:/evil",
        "C:\\evil",
        "https://evil.example/",
        "nåme\0evil",
        ".",
        "not there",
    ] {
        assert!(p.relink("cover", bad, root).is_err(), "{bad}")
    }
}
#[cfg(unix)]
#[test]
fn symlink_prefix_confinement_including_missing_child() {
    let tmp = Temp::new();
    let outside = Temp::new();
    fs::write(outside.0.join("exists"), b"test").unwrap();
    std::os::unix::fs::symlink(&outside.0, tmp.0.join("escape")).unwrap();
    for sub in ["escape/exists", "escape/not-there", "escape/../x"] {
        let mut d = doc();
        d["assets"][0]["path"] = json!(sub);
        let p = Project::from_document(d).unwrap();
        let err = p.resolve_assets(&tmp.0).unwrap_err();
        assert_eq!(err.path, "$.assets[0].path");
        assert!(err.message.contains("escapes"));
    }
}
#[test]
fn lrc_import_single_multiple_metadata_errors_and_last_interval() {
    let original = first();
    let p = original
        .import_lrc("captions", "\u{feff}[ti:Study]\r\n[00:00.1]One line\r\n")
        .unwrap();
    assert_eq!(lyric(&p.evaluate_frame(2, 0.).unwrap()), None);
    assert_eq!(
        lyric(&p.evaluate_frame(89, 0.).unwrap()).unwrap().0,
        "One line"
    );
    assert_eq!(
        p.document()["scenes"][0]["layers"][2]["cues"][0]["endUs"],
        3_000_000
    );
    assert_eq!(
        lyric(&original.evaluate_frame(89, 0.).unwrap()).unwrap().0,
        "Second cue"
    );
    let c = lrc::parse_lrc("[00:01.002][00:00.15]Both\n[00:02]B", 3_000_000).unwrap();
    assert_eq!(
        c.iter().map(|x| (x.start_us, x.end_us)).collect::<Vec<_>>(),
        vec![(150000, 1002000), (1002000, 2000000), (2000000, 3000000)]
    );
    for bad in [
        "[00:70]x",
        "[00:00]",
        "[00:00.0009]too precise",
        "[offset:15]",
        "untimed",
        "[00:02]at end",
    ] {
        assert_eq!(
            lrc::parse_lrc(bad, 2_000_000).unwrap_err().path,
            "lrc.line[1]"
        );
    }
    assert_eq!(
        lrc::parse_lrc("[00:00]first\n[00:00]duplicate", 2_000_000)
            .unwrap_err()
            .path,
        "lrc.line[2]"
    );
}

#[test]
fn animation_holds_nearest_endpoint_and_preserves_layer_order_with_video_and_waveform() {
    let mut d = doc();
    d["assets"][0]["kind"] = json!("video");
    d["audioAssetId"] = json!("cover");
    d["scenes"][0]["layers"][0]["type"] = json!("video");
    d["scenes"][0]["layers"][0]["fit"] = json!("contain");
    let keys = json!([{"timeUs":100000,"property":"opacity","value":0.25},{"timeUs":300000,"property":"opacity","value":0.75}]);
    d["scenes"][0]["layers"][1]["keyframes"] = keys.clone();
    d["scenes"][0]["layers"].as_array_mut().unwrap().insert(2,json!({"id":"wave","type":"waveform","y":100.5,"opacity":0.2,"color":"#Bb00cc","keyframes":keys}));
    let p = Project::from_document(d).unwrap();
    for (frame, want) in [(89, 0.75), (0, 0.25), (6, 0.5)] {
        let f = p.evaluate_frame(frame, 0.).unwrap();
        assert!(
            matches!(&f.commands[..],[DrawCommand::Video{fit:Fit::Contain,..},DrawCommand::BassPulse{opacity:a,scale,..},DrawCommand::Waveform{color:[187,0,204],y,opacity:b},DrawCommand::Lyrics{..}] if *a==want && *b==want && *scale==1. && *y==100.5 )
        );
    }
}
#[test]
fn scene_gaps_are_black_and_unsupported_version_keeps_original_file() {
    let mut d = doc();
    d["scenes"][0]["endUs"] = json!(1_000_000);
    d["scenes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"end","startUs":2_000_000,"endUs":3_000_000,"layers":[]}));
    let p = Project::from_document(d.clone()).unwrap();
    assert!(!p.evaluate_frame(29, 0.).unwrap().commands.is_empty());
    assert!(p.evaluate_frame(30, 0.).unwrap().commands.is_empty());
    d["scenes"][1]["startUs"] = json!(999999);
    assert!(Project::from_document(d).is_err());
    let tmp = Temp::new();
    let path = tmp.0.join("projek.versemotion.json");
    let orig = "{\"schemaVersion\":2,\"untouched\":true}";
    fs::write(&path, orig).unwrap();
    assert_eq!(Project::load(&path).unwrap_err().path, "$.schemaVersion");
    assert_eq!(fs::read_to_string(&path).unwrap(), orig);
}

#[test]
fn lrc_tolerant_import_retains_good_rows_reports_bad_and_never_reserves_invalid_row_times() {
    let p = first();
    let source = "[00:00]First\nmalformed line\n[00:01][00:bad]Bad partial row\n[00:01]Second";
    let (edited, diagnostics) = p.import_lrc_with_diagnostics("captions", source).unwrap();
    assert_eq!(
        diagnostics
            .iter()
            .map(|d| d.path.as_str())
            .collect::<Vec<_>>(),
        ["lrc.line[2]", "lrc.line[3]"]
    );
    assert_eq!(
        lyric(&edited.evaluate_frame(29, 0.).unwrap()).unwrap().0,
        "First"
    );
    assert_eq!(
        lyric(&edited.evaluate_frame(30, 0.).unwrap()).unwrap().0,
        "Second"
    );
    assert_eq!(
        lyric(&p.evaluate_frame(30, 0.).unwrap()).unwrap().0,
        "First frame"
    );
    assert_eq!(
        p.import_lrc("captions", source).unwrap_err().path,
        "lrc.line[2]"
    );
}
#[test]
fn lrc_no_valid_cues_conflicting_times_and_ambiguous_offset_remain_atomic_errors() {
    let p = first();
    let orig = p.to_json();
    for (input, where_) in [
        ("bad\nalso malformed", "lrc.line[1]"),
        ("[00:00]first\n[00:00]overlap", "lrc.line[2]"),
        ("[00:00]first\n[00:03]past end", "lrc.line[2]"),
        ("[offset:100]\n[00:00]first", "lrc.line[1]"),
    ] {
        let err = p
            .import_lrc_with_diagnostics("captions", input)
            .unwrap_err();
        assert_eq!(err.path, where_);
        assert_eq!(p.to_json(), orig);
    }
}
