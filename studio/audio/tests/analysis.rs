// All fixtures are non-musical diagnostic PCM or a black timebase. No network/media downloads.
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};
use versemotion_audio::{analyze, AudioSample, Peak, SAMPLE_RATE};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        loop {
            let p = std::env::temp_dir().join(format!(
                "vm-audio-test-{}-{}",
                std::process::id(),
                N.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&p) {
                Ok(()) => return Self(p),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => panic!("{e}"),
            };
        }
    }
    fn file(&self, s: &str) -> PathBuf {
        self.0.join(s)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn wav(path: &Path, n: u32, channels: u16, mut sample: impl FnMut(u32, u16) -> i16) {
    let mut w = BufWriter::new(File::create(path).unwrap());
    let data = n * 2 * channels as u32;
    w.write_all(b"RIFF").unwrap();
    w.write_all(&(data + 36).to_le_bytes()).unwrap();
    w.write_all(b"WAVEfmt ").unwrap();
    w.write_all(&16u32.to_le_bytes()).unwrap();
    w.write_all(&1u16.to_le_bytes()).unwrap();
    w.write_all(&channels.to_le_bytes()).unwrap();
    w.write_all(&SAMPLE_RATE.to_le_bytes()).unwrap();
    w.write_all(&(SAMPLE_RATE * channels as u32 * 2).to_le_bytes())
        .unwrap();
    w.write_all(&(channels * 2).to_le_bytes()).unwrap();
    w.write_all(&16u16.to_le_bytes()).unwrap();
    w.write_all(b"data").unwrap();
    w.write_all(&data.to_le_bytes()).unwrap();
    for i in 0..n {
        for ch in 0..channels {
            w.write_all(&sample(i, ch).to_le_bytes()).unwrap();
        }
    }
    w.flush().unwrap();
}
fn tone(n: u32, hz: f64) -> i16 {
    (15000. * (std::f64::consts::TAU * hz * (n as f64 / SAMPLE_RATE as f64)).sin()).round() as i16
}
#[test]
fn silence_tail_bins_source_and_invalid_clock() {
    let d = Temp::new();
    let p = d.file("zero.wav");
    wav(&p, 48001, 1, |_, _| 0);
    let before = fs::read(&p).unwrap();
    let a = analyze(&p, None, None).unwrap();
    assert_eq!(a.sample_count(), 48001);
    assert_eq!(a.peak_levels()[0].len(), 188);
    assert_eq!(
        a.peak_levels().last().unwrap(),
        &[Peak { min: 0., max: 0. }]
    );
    for frame in [89, 3, 45, 44, 0, u64::MAX] {
        assert_eq!(a.at_frame(frame, 30).unwrap(), AudioSample::default());
    }
    assert!(a.at_frame(10, 0).is_err());
    assert_eq!(before, fs::read(&p).unwrap());
}
#[test]
fn selectivity_order_and_cache_invalidation_same_path_and_size() {
    let d = Temp::new();
    let p = d.file("source.wav");
    let cache = d.file("derived");
    wav(&p, 2 * SAMPLE_RATE, 1, |i, _| tone(i, 93.75));
    let a = analyze(&p, None, Some(&cache)).unwrap();
    assert!(!a.cache_hit());
    let mut indexed = Vec::new();
    for i in 0..90 {
        indexed.push(a.at_frame(i, 30).unwrap());
    }
    assert!(indexed[30].bass > 0.95, "{}", indexed[30].bass);
    let b = analyze(&p, Some(0), Some(&cache)).unwrap();
    assert!(b.cache_hit());
    for i in [89usize, 3, 45, 44, 0, 30, 3] {
        assert_eq!(b.at_frame(i as u64, 30).unwrap(), indexed[i]);
    }
    let a_peak = a.peak_levels();
    assert_eq!(b.peak_levels(), a_peak);
    wav(&p, 2 * SAMPLE_RATE, 1, |i, _| tone(i, 3000.));
    let c = analyze(&p, None, Some(&cache)).unwrap();
    assert!(!c.cache_hit());
    let rejected = c.at_time(1, 1).unwrap().bass;
    assert!(rejected < 0.02, "off-band leaked: {rejected}");
    assert!(c
        .at_time(1, 1)
        .unwrap()
        .waveform
        .iter()
        .any(|v| v.abs() > 0.1));
    assert_eq!(
        a.at_time(1, 1).unwrap(),
        indexed[30],
        "original analysis must not change after source replacement"
    );
}
#[test]
fn impulse_centered_window_at_exact_rational_and_nondestructive_downmix() {
    let d = Temp::new();
    let p = d.file("impulse.wav");
    // A positive impulse in both channels has the same frequency, timestamp and sign after downmix.
    wav(&p, SAMPLE_RATE * 2, 2, |i, _| {
        if i == SAMPLE_RATE {
            16000
        } else {
            0
        }
    });
    let a = analyze(&p, None, None).unwrap();
    let base = &a.peak_levels()[0];
    let at = (SAMPLE_RATE / 256) as usize;
    assert!(base[at].max > 0.45);
    assert_eq!(base[at - 1].max, 0.);
    assert_eq!(a.at_time(3, 5).unwrap().waveform[127], base[at].max);
    assert_eq!(a.at_time(7, 5).unwrap().waveform[0], base[at].max);
    assert!(a.at_time(3, 5).unwrap().waveform[..127]
        .iter()
        .all(|p| *p == 0.));
    assert_eq!(a.at_time(6, 10).unwrap(), a.at_frame(18, 30).unwrap());
    wav(&p, SAMPLE_RATE, 2, |i, ch| {
        if ch == 0 {
            tone(i, 93.75)
        } else {
            -tone(i, 93.75)
        }
    });
    let cancel = analyze(&p, None, None).unwrap();
    assert_eq!(cancel.at_time(1, 2).unwrap(), AudioSample::default());
}
#[test]
fn container_origin_delayed_stream_ordinal_and_decode_error() {
    let d = Temp::new();
    let z = d.file("silence.wav");
    let signal = d.file("tone.wav");
    let mkv = d.file("offset.mkv");
    wav(&z, SAMPLE_RATE * 2, 1, |_, _| 0);
    wav(&signal, SAMPLE_RATE, 1, |i, _| tone(i, 93.75));
    let ff = Command::new("ffmpeg")
        .args(["-nostdin", "-loglevel", "error", "-i"])
        .arg(&z)
        .args(["-itsoffset", "0.5", "-i"])
        .arg(&signal)
        .args(["-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le"])
        .arg(&mkv)
        .output()
        .unwrap();
    assert!(
        ff.status.success(),
        "{}",
        String::from_utf8_lossy(&ff.stderr)
    );
    let cache = d.file("cache");
    let a = analyze(&mkv, Some(0), Some(&cache)).unwrap();
    assert_eq!(a.at_time(3, 4).unwrap(), AudioSample::default());
    let b = analyze(&mkv, Some(1), Some(&cache)).unwrap();
    assert!(!b.cache_hit());
    assert_eq!(b.sample_count(), SAMPLE_RATE as u64 * 3 / 2);
    assert_eq!(b.at_time(1, 5).unwrap().bass, 0.);
    assert!(b.at_time(3, 4).unwrap().bass > 0.9);
    assert!(analyze(&mkv, Some(2), Some(&cache))
        .err()
        .unwrap()
        .to_string()
        .contains("stream 2"));
    assert!(fs::read_dir(&cache).unwrap().all(|e| !e
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with('.')));
}
#[test]
fn truncated_index_is_not_used_or_destructively_replaced() {
    let d = Temp::new();
    let p = d.file("tone.wav");
    wav(&p, SAMPLE_RATE, 1, |i, _| tone(i, 117.2));
    let cache = d.file("cache");
    let cold = analyze(&p, None, Some(&cache))
        .unwrap()
        .at_time(1, 2)
        .unwrap();
    let entry = fs::read_dir(&cache)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path()
        .join("features.bin");
    fs::write(&entry, b"broken").unwrap();
    let recovered = analyze(&p, None, Some(&cache)).unwrap();
    assert!(!recovered.cache_hit());
    assert_eq!(cold, recovered.at_time(1, 2).unwrap());
    assert_eq!(fs::read(entry).unwrap(), b"broken");
}
#[test]
#[ignore = "180-second cold/cache/RSS benchmark; run release with --ignored --nocapture"]
fn full_length_diagnostic() {
    let d = Temp::new();
    let p = d.file("diagnostic-180s.wav");
    let cache = d.file("cache");
    wav(&p, SAMPLE_RATE * 180, 1, |i, _| {
        if (i / SAMPLE_RATE) % 4 < 2 {
            tone(i, 93.75)
        } else {
            tone(i, 3000.)
        }
    });
    let t = Instant::now();
    let a = analyze(&p, None, Some(&cache)).unwrap();
    let cold = t.elapsed();
    let t = Instant::now();
    let b = analyze(&p, None, Some(&cache)).unwrap();
    let hit = t.elapsed();
    assert!(b.cache_hit());
    let t = Instant::now();
    for f in (0..5400).rev() {
        let xa = a.at_frame(f, 30).unwrap();
        let xb = b.at_frame(f, 30).unwrap();
        assert_eq!(xa, xb);
    }
    println!(
        "seconds=180 samples={} cold_ms={} cache_ms={} reverse_2x5400_frames_ms={}",
        a.sample_count(),
        cold.as_millis(),
        hit.as_millis(),
        t.elapsed().as_millis()
    );
}
#[test]
fn supervisor_owns_partial_staging_and_success_publishes_independently() {
    use versemotion_audio::analyze_with_scratch;
    let d = Temp::new();
    let p = d.file("src.wav");
    let scratch = d.file("job");
    let cache = d.file("cache");
    wav(&p, 3000, 1, |_, _| 0);
    let a = analyze_with_scratch(&p, None, Some(&cache), &scratch).unwrap();
    assert!(!a.cache_hit());
    assert_eq!(fs::read_dir(&scratch).unwrap().count(), 0);
    assert!(analyze_with_scratch(&p, None, Some(&cache), &scratch)
        .unwrap()
        .cache_hit());
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
    assert!(analyze_with_scratch(&p, Some(9), Some(&cache), &scratch).is_err());
    assert_eq!(fs::read_dir(&scratch).unwrap().count(), 0);
}
#[test]
fn short_internal_timestamp_gap_stays_silent_in_place() {
    let d = Temp::new();
    let wavfile = d.file("dc.wav");
    let mux = d.file("gap.mka");
    wav(&wavfile, SAMPLE_RATE * 2, 1, |_, _| 8192);
    let proc = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(&wavfile)
        .args([
            "-af",
            "asetnsamples=n=480:p=0,aselect='not(between(n,70,75))'",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&mux)
        .output()
        .unwrap();
    assert!(
        proc.status.success(),
        "{}",
        String::from_utf8_lossy(&proc.stderr)
    );
    let a = analyze(&mux, None, None).unwrap();
    assert_eq!(a.sample_count(), SAMPLE_RATE as u64 * 2);
    // Last waveform point is at query time + .4: compare .68s, .72s (packet gap), .78s.
    assert!(a.at_time(28, 100).unwrap().waveform[127] > 0.2);
    assert_eq!(a.at_time(32, 100).unwrap().waveform[127], 0.);
    assert!(a.at_time(38, 100).unwrap().waveform[127] > 0.2);
}

#[test]
fn bounded_preview_never_truncates_or_retains_oversized_pcm() {
    let t = Temp::new();
    let audio = t.file("silence.wav");
    let scratch = t.file("cache");
    fs::create_dir(&scratch).unwrap();
    wav(&audio, 4097, 1, |_,_| 0);
    assert!(versemotion_audio::analyze_preview_limited(&audio, &scratch, 4096).err().unwrap().to_string().contains("budget"));
    assert_eq!(scratch.read_dir().unwrap().count(), 0);
    assert_eq!(versemotion_audio::analyze_preview_limited(&audio, &scratch, 4097).unwrap().sample_count(),4097);
    assert_eq!(scratch.read_dir().unwrap().count(), 0);
}
