//! The timeline waveform covers the *project* clock, not the source's duration.
//! Aggregate max absolute magnitudes from the existing min/max pyramid so short
//! transients survive downsampling. No full PCM read or source samples in the JSON.
use crate::{run_task, util::*};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Instant,
};
use versemotion_audio::{Peak, SAMPLE_RATE};

const BASE: u128 = 256;
const LIMIT: u128 = 512;

fn project_peaks(base: &[Peak], audio_samples: u64, project_duration_us: u64) -> Vec<f32> {
    let total = (u128::from(project_duration_us) * u128::from(SAMPLE_RATE)).div_ceil(1_000_000);
    let count = total.div_ceil(BASE).clamp(1, LIMIT);
    let audio = u128::from(audio_samples).min(total);
    (0..count)
        .map(|i| {
            let start = i * total / count;
            let stop = ((i + 1) * total).div_ceil(count).min(audio);
            if start >= stop {
                return 0.;
            }
            // The base level spans 256 samples per min/max pair. A partial overlap
            // inherits the containing pair's magnitude (at most 5.34 ms resolution).
            let first = (start / BASE) as usize;
            let end = (stop.div_ceil(BASE) as usize).min(base.len());
            base.get(first..end)
                .unwrap_or_default()
                .iter()
                .map(|p| p.min.abs().max(p.max.abs()))
                .filter(|p| p.is_finite())
                .fold(0f32, f32::max)
                .clamp(0., 1.)
        })
        .collect()
}
#[derive(Serialize, Deserialize)]
struct Job {
    source: PathBuf,
    receipt: PathBuf,
    cache: Option<PathBuf>,
    project_duration_us: u64,
}

pub fn analyze(
    source: &Path,
    duration: u64,
    cache: Option<PathBuf>,
    marker: Option<&Path>,
) -> Result<Value> {
    let started = Instant::now();
    check(marker)?;
    // Keep private decode staging in the cache filesystem when available so the
    // audio crate can atomically publish an analysis on a cold run.
    let temp = std::env::temp_dir();
    let dir = cache.as_deref().unwrap_or(&temp);
    fs::create_dir_all(dir)?;
    let scratch = Scratch::new(&dir.canonicalize()?)?;
    let mut frozen = scratch.0.join("audio");
    if let Some(ext) = source.extension() {
        frozen.set_extension(ext);
    }
    freeze(source, &frozen, marker)?;
    let job = Job {
        source: frozen,
        receipt: scratch.0.join("waveform.json"),
        cache,
        project_duration_us: duration,
    };
    run_task(&scratch, &job, "--internal-analysis", marker)?;
    let mut data: Value = serde_json::from_str(&read_text(&job.receipt, 64 << 10)?)?;
    data["wallMs"] = json!(started.elapsed().as_millis() as u64);
    Ok(data)
}
fn perform(path: &Path) -> Result<()> {
    let job: Job = serde_json::from_str(&read_text(path, 1 << 20)?)?;
    let analysis = versemotion_audio::analyze_with_scratch(
        &job.source,
        None,
        job.cache.as_deref(),
        parent(&job.receipt),
    )?;
    let base = analysis
        .peak_levels()
        .first()
        .ok_or("audio has no base peak level")?;
    let peaks = project_peaks(base, analysis.sample_count(), job.project_duration_us);
    let duration_us =
        (u128::from(analysis.sample_count()) * 1_000_000 / u128::from(SAMPLE_RATE)) as u64;
    fs::write(
        job.receipt,
        serde_json::to_vec(&json!({
            "stage":"complete","durationUs":duration_us,"projectDurationUs":job.project_duration_us,
            "peaks":peaks,"sampleRate":SAMPLE_RATE,"analysisCacheHit":analysis.cache_hit()
        }))?,
    )?;
    Ok(())
}
pub fn internal(path: &Path) -> i32 {
    match perform(path) {
        Ok(()) => 0,
        Err(e) => {
            message("analyzing", &e);
            1
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_peak_and_pads_silence() {
        let mut base = vec![Peak::default(); 188];
        base[93] = Peak {
            min: -0.8,
            max: 0.25,
        };
        let result = project_peaks(&base, 48_000, 3_000_000);
        assert_eq!(result.len(), 512);
        assert!(result[83..89].contains(&0.8));
        assert!(result[171..].iter().all(|x| *x == 0.));
    }
    #[test]
    fn clamps_short_intervals_and_normalized_bounds() {
        assert_eq!(
            project_peaks(
                &[Peak {
                    min: -1.2,
                    max: 0.3
                }],
                256,
                1
            ),
            vec![1.]
        );
        assert_eq!(project_peaks(&[Peak::default()], 256, 1), vec![0.]);
    }
}
