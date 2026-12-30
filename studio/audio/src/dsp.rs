//! Positive-frequency Goertzel bins in a Hann window, centered on a fixed hop grid.
use super::{Peak, SAMPLE_RATE};
use std::io::{self, Read};
pub(crate) const HOP: usize = 512;
const N: usize = 2048;
pub(crate) const BIN: usize = 256;
const BANDS: usize = 6; // FFT bin centres 46.875 .. 164.0625 Hz (40..=180 Hz).
#[derive(Debug)]
pub(crate) struct Features {
    pub n: u64,
    pub peaks: Vec<Peak>,
    pub bass: Vec<f32>,
}
fn peak_of(x: f32) -> Peak {
    Peak { min: x, max: x }
}
pub(crate) fn merge(a: Peak, b: Peak) -> Peak {
    Peak {
        min: a.min.min(b.min),
        max: a.max.max(b.max),
    }
}

struct Windows {
    samples: [f32; N],
    used: usize,
    hann: [f64; N],
    coeff: [f64; BANDS],
    bass: Vec<f32>,
}
impl Windows {
    fn new() -> Self {
        let tau = std::f64::consts::TAU;
        Self {
            samples: [0.; N],
            used: N / 2,
            hann: std::array::from_fn(|i| 0.5 - 0.5 * (tau * i as f64 / (N - 1) as f64).cos()),
            coeff: std::array::from_fn(|i| 2. * (tau * (i + 2) as f64 / N as f64).cos()),
            bass: Vec::new(),
        }
    }
    fn push(&mut self, x: f32) {
        self.samples[self.used] = x;
        self.used += 1;
        if self.used != N {
            return;
        }
        let mut a = [0.; BANDS];
        let mut b = [0.; BANDS];
        for (&sample, weight) in self.samples.iter().zip(&self.hann) {
            let wx = sample as f64 * weight;
            for k in 0..BANDS {
                let q = wx + self.coeff[k] * a[k] - b[k];
                b[k] = a[k];
                a[k] = q;
            }
        }
        let power: f64 = (0..BANDS)
            .map(|k| (a[k] * a[k] + b[k] * b[k] - self.coeff[k] * a[k] * b[k]).max(0.))
            .sum();
        self.bass
            .push((power.sqrt() * (4. / (N as f64 - 1.))) as f32);
        self.samples.copy_within(HOP.., 0);
        self.used = N - HOP;
    }
}
pub(crate) fn extract(mut input: impl Read) -> io::Result<Features> {
    let mut n = 0u64;
    let mut peaks = Vec::new();
    let mut pending = None;
    let mut w = Windows::new();
    let mut bytes = [0u8; 32 * 1024 + 3];
    let mut carry = 0;
    loop {
        let count = match input.read(&mut bytes[carry..]) {
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            x => x?,
        };
        if count == 0 {
            if carry != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "partial f32 PCM sample",
                ));
            }
            break;
        }
        let end = carry + count;
        let aligned = end & !3;
        for chunk in bytes[..aligned].chunks_exact(4) {
            let x = f32::from_le_bytes(chunk.try_into().unwrap());
            if !x.is_finite() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "non-finite PCM sample",
                ));
            }
            // Analysis copy only; public time-domain samples and peaks are normalized.
            let x = x.clamp(-1., 1.);
            w.push(x);
            n += 1;
            pending = Some(pending.map_or(peak_of(x), |p| merge(p, peak_of(x))));
            if n % (BIN as u64) == 0 {
                peaks.push(pending.take().unwrap());
            }
        }
        carry = end - aligned;
        bytes.copy_within(aligned..end, 0);
    }
    if n == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "empty decoded audio stream",
        ));
    }
    if let Some(p) = pending {
        peaks.push(p);
    }
    let count = n.div_ceil(HOP as u64) + 1;
    while (w.bass.len() as u64) < count {
        w.push(0.);
    }
    let mut sorted = w.bass.clone();
    let i = (sorted.len() - 1) * 95 / 100;
    let (_, p95, _) = sorted.select_nth_unstable_by(i, f32::total_cmp);
    // -60 dBFS floor: do not amplify Hann leakage from an entirely off-band track.
    let norm = (*p95).max(0.001);
    // Keep pre-clamp normalized values: interpolate, then clamp exactly once at query time.
    for v in &mut w.bass {
        *v /= norm;
    }
    debug_assert_eq!(SAMPLE_RATE, 48000);
    Ok(Features {
        n,
        peaks,
        bass: w.bass,
    })
}
