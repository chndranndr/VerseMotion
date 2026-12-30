//! Offline mono analysis of local media. No music is supplied, synthesized or modified.
//! The original asset (not this mono copy) is the source of export audio.
mod dsp;
mod storage;
use std::{
    fs::{self, File},
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::Path,
    sync::Mutex,
};
use storage::{Scratch, PCM};
pub const SAMPLE_RATE: u32 = 48_000;
pub const WAVE_POINTS: usize = 128;
const HALF_WINDOW: i128 = 19_200;
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Peak {
    pub min: f32,
    pub max: f32,
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AudioSample {
    pub bass: f32,
    pub waveform: [f32; WAVE_POINTS],
}
impl Default for AudioSample {
    fn default() -> Self {
        Self {
            bass: 0.,
            waveform: [0.; WAVE_POINTS],
        }
    }
}
pub struct AudioAnalysis {
    samples: u64,
    levels: Vec<Vec<Peak>>,
    env: Vec<f32>,
    pcm: Mutex<(File, Vec<u8>)>,
    hit: bool,
    // Declared after the open file so Windows closes it before cleanup.
    _scratch: Option<Scratch>,
}
/// Decode an audio stream, numbered by *audio ordinal* (not absolute stream index).
/// Time zero is the start of the source container, so a delayed audio stream has leading silence.
/// If supplied, cache_dir must be application-owned. Neither mode writes to the source.
pub fn analyze(
    path: &Path,
    audio_stream: Option<u32>,
    cache_dir: Option<&Path>,
) -> io::Result<AudioAnalysis> {
    let temp = std::env::temp_dir();
    analyze_with_scratch(path, audio_stream, cache_dir, cache_dir.unwrap_or(&temp))
}
/// Like [analyze], but stage under a supervisor-owned job directory so process-group
/// termination can clean partial decodes. Use the cache filesystem for atomic promotion;
/// cross-device misses still return a private usable analysis without populating the cache.
pub fn analyze_with_scratch(
    path: &Path,
    audio_stream: Option<u32>,
    cache_dir: Option<&Path>,
    scratch_parent: &Path,
) -> io::Result<AudioAnalysis> {
    let path = path.canonicalize()?;
    if !path.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "audio asset must be a local file",
        ));
    }
    let stream = audio_stream.unwrap_or(0);
    let root = cache_dir.unwrap_or(scratch_parent);
    fs::create_dir_all(root)?;
    let target = if cache_dir.is_some() {
        Some(root.join(storage::fingerprint(&path, stream)?))
    } else {
        None
    };
    if let Some(dir) = target.as_deref() {
        if dir.is_dir() {
            if let Ok(data) = storage::load(dir) {
                return AudioAnalysis::open(dir, data, None, true);
            }
        }
    }
    fs::create_dir_all(scratch_parent)?;
    let tmp = Scratch::new(scratch_parent)?;
    storage::decode(&path, stream, &tmp.0.join(PCM))?;
    let data = dsp::extract(BufReader::new(File::open(tmp.0.join(PCM))?))?;
    if let Some(dir) = target.as_deref() {
        // Do not publish an index under a stale key if the producer changed its source in flight.
        if root.join(storage::fingerprint(&path, stream)?) != dir {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "source changed during audio analysis; retry with a frozen input",
            ));
        }
        storage::write(&tmp.0, &data)?;
        match fs::rename(&tmp.0, dir) {
            Ok(()) => return AudioAnalysis::open(dir, data, None, false),
            Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {}
            Err(e) if !dir.exists() => return Err(e),
            Err(_) => {
                // A simultaneous complete writer won, or this key is corrupt.
                if let Ok(valid) = storage::load(dir) {
                    return AudioAnalysis::open(dir, valid, None, true);
                }
                // Leave foreign/broken entries alone; the fresh private result is still usable.
            }
        }
    }
    let own = tmp.0.clone();
    AudioAnalysis::open(&own, data, Some(tmp), false)
}
/// Session-private analysis. Cap actual decoded samples inside FFmpeg rather than
/// trusting duration metadata, reject (never silently truncate) an oversized source.
pub fn analyze_preview_limited(source: &Path, scratch_root: &Path, max_samples: u64) -> io::Result<AudioAnalysis> {
    let scratch = Scratch::new(scratch_root)?;
    let pcm = scratch.0.join(PCM);
    storage::decode_bounded(source, 0, &pcm, Some(max_samples))?;
    if fs::metadata(&pcm)?.len() / 4 > max_samples {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "preview PCM exceeds session budget"));
    }
    let data = dsp::extract(BufReader::new(File::open(&pcm)?))?;
    let dir = scratch.0.clone();
    AudioAnalysis::open(&dir, data, Some(scratch), false)
}
impl AudioAnalysis {
    fn open(
        dir: &Path,
        data: dsp::Features,
        scratch: Option<Scratch>,
        hit: bool,
    ) -> io::Result<Self> {
        let mut levels = vec![data.peaks];
        while levels.last().unwrap().len() > 1 {
            let next = levels
                .last()
                .unwrap()
                .chunks(2)
                .map(|p| {
                    if p.len() == 2 {
                        dsp::merge(p[0], p[1])
                    } else {
                        p[0]
                    }
                })
                .collect();
            levels.push(next);
        }
        Ok(Self {
            samples: data.n,
            levels,
            env: data.bass,
            pcm: Mutex::new((File::open(dir.join(PCM))?, Vec::new())),
            hit,
            _scratch: scratch,
        })
    }
    /// Decoded duration in exact units of 1/48000 seconds, including source-timestamp gaps.
    pub fn sample_count(&self) -> u64 {
        self.samples
    }
    /// Base level covers 256 samples per pair; level L covers 256 × 2^L. Final bins can be partial.
    pub fn peak_levels(&self) -> &[Vec<Peak>] {
        &self.levels
    }
    pub fn cache_hit(&self) -> bool {
        self.hit
    }
    pub fn at_frame(&self, frame: u64, fps: u32) -> io::Result<AudioSample> {
        self.at_time(frame, fps)
    }
    /// Evaluate a nonnegative rational number of seconds. Uses integer time for nearest-sample
    /// rounding and envelope centre selection; no mutable playback cursor/history is consulted.
    pub fn at_time(&self, numerator: u64, denominator: u32) -> io::Result<AudioSample> {
        if denominator == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "zero time denominator",
            ));
        }
        let d = i128::from(denominator);
        let pos = i128::from(numerator) * i128::from(SAMPLE_RATE);
        let mut sample = AudioSample::default();
        let n = i128::from(self.samples);
        if pos < n * d {
            let den = d * dsp::HOP as i128;
            let i = (pos / den) as usize;
            let f = (pos % den) as f64 / den as f64;
            let a = self.env[i] as f64;
            sample.bass = (a + (self.env[i + 1] as f64 - a) * f).clamp(0., 1.) as f32;
        }
        let last = (WAVE_POINTS - 1) as i128;
        let indices: [i128; WAVE_POINTS] = std::array::from_fn(|j| {
            let num = pos * last + (2 * j as i128 - last) * HALF_WINDOW * d;
            let den = d * last;
            (2 * num + den).div_euclid(2 * den)
        });
        let start = indices[0].max(0);
        let end = (indices[WAVE_POINTS - 1] + 1).min(n);
        if start >= end {
            return Ok(sample);
        }
        let mut guard = self
            .pcm
            .lock()
            .map_err(|_| io::Error::other("audio read lock poisoned"))?;
        let (file, buf) = &mut *guard;
        file.seek(SeekFrom::Start(start as u64 * 4))?;
        buf.resize((end - start) as usize * 4, 0);
        file.read_exact(buf)?;
        for (out, i) in sample.waveform.iter_mut().zip(indices) {
            if i >= start && i < end {
                let off = (i - start) as usize * 4;
                let v = f32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
                if !v.is_finite() {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "non-finite sample in PCM cache",
                    ));
                }
                *out = v.clamp(-1., 1.);
            }
        }
        Ok(sample)
    }
}
