//! Offline LRC importer with explicit strict and recoverable-diagnostic modes. Accepts plain timed lines and multiple leading time
//! tags. Common descriptive metadata is ignored; unsupported directives (including
//! LRC offset) produce line-numbered diagnostics rather than silently shifting sync.
use super::*;
use std::collections::HashSet;

fn timestamp(tag: &str) -> Option<u64> {
    let (m, s) = tag.split_once(':')?;
    let (s, f) = s.split_once('.').map_or((s, None), |(s, f)| (s, Some(f)));
    if m.is_empty()
        || !m.bytes().all(|b| b.is_ascii_digit())
        || s.len() != 2
        || !s.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let sec: u64 = s.parse().ok()?;
    if sec >= 60 {
        return None;
    }
    let frac = match f {
        None => 0,
        Some(f) if (1..=3).contains(&f.len()) && f.bytes().all(|b| b.is_ascii_digit()) => {
            f.parse::<u64>().ok()? * 10u64.pow(6 - f.len() as u32)
        }
        _ => return None,
    };
    m.parse::<u64>()
        .ok()?
        .checked_mul(60)?
        .checked_add(sec)?
        .checked_mul(1_000_000)?
        .checked_add(frac)
}
/// Strict mode for callers that require every non-metadata row to be valid.
pub fn parse_lrc(source: &str, duration_us: u64) -> Result<Vec<Cue>> {
    parse_internal(source, duration_us, false).map(|(cues, _)| cues)
}

/// Preserve valid lines, surface one line-numbered diagnostic for each skipped row.
/// Reject duplicate timestamps, out-of-range timings and offset directives in
/// either mode: those affect the interpretation of the whole import.
pub fn parse_lrc_with_diagnostics(
    source: &str,
    duration_us: u64,
) -> Result<(Vec<Cue>, Vec<CoreError>)> {
    parse_internal(source, duration_us, true)
}
fn parse_internal(
    source: &str,
    duration_us: u64,
    tolerant: bool,
) -> Result<(Vec<Cue>, Vec<CoreError>)> {
    if duration_us == 0 || duration_us > MAX_SAFE {
        return Err(CoreError::at(
            "durationUs",
            "expected positive safe integer",
        ));
    }
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let mut diagnostics = Vec::new();
    for (i, s) in source.trim_start_matches('\u{feff}').lines().enumerate() {
        let line = s.trim();
        if line.is_empty() {
            continue;
        }
        let line_err = |s: &str| CoreError::at(&format!("lrc.line[{}]", i + 1), s);
        if line.to_ascii_lowercase().starts_with("[offset:") {
            return Err(line_err(
                "LRC offset is unsupported; use project lyricOffsetUs explicitly",
            ));
        }
        if let Some(tag) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            if !tag.contains([']', '['])
                && tag.split_once(':').is_some_and(|(k, _)| {
                    ["ar", "al", "ti", "by", "au", "re", "ve", "length"].contains(&k)
                })
            {
                continue;
            }
        }
        let parsed = (|| -> Result<(Vec<u64>, &str)> {
            let mut times = Vec::new();
            let mut line = line;
            while let Some(rest) = line.strip_prefix('[') {
                let (tag, after) = rest
                    .split_once(']')
                    .ok_or_else(|| line_err("unterminated timestamp"))?;
                if !times.is_empty() && !tag.starts_with(|c: char| c.is_ascii_digit()) {
                    break;
                }
                let t = timestamp(tag).ok_or_else(|| {
                    line_err(
                        "expected [mm:ss] or [mm:ss.xxx]; use project lyricOffsetUs for offsets",
                    )
                })?;
                times.push(t);
                line = after.trim_start();
            }
            if times.is_empty() {
                return Err(line_err("missing leading timestamp"));
            }
            if line.is_empty() {
                return Err(line_err("timed lyric is empty"));
            }
            Ok((times, line))
        })();
        let (times, text) = match parsed {
            Ok(v) => v,
            Err(e) if tolerant => {
                diagnostics.push(e);
                continue;
            }
            Err(e) => return Err(e),
        };
        // Only commit times from wholly valid rows. Never let a partially parsed
        // malformed row consume a timestamp needed by a valid row later.
        for t in times {
            if t >= duration_us {
                return Err(line_err("timestamp outside scene duration"));
            }
            if !seen.insert(t) {
                return Err(line_err("duplicate lyric timestamp"));
            }
            rows.push((t, text.to_owned()));
        }
    }
    if rows.is_empty() {
        return Err(diagnostics
            .into_iter()
            .next()
            .unwrap_or_else(|| CoreError::at("lrc", "no timed lyric lines")));
    }
    rows.sort_by_key(|r| r.0);
    let mut end = duration_us;
    let mut result = Vec::with_capacity(rows.len());
    for (i, (start, text)) in rows.into_iter().enumerate().rev() {
        result.push(Cue {
            id: format!("cue-{}", i + 1),
            start_us: start,
            end_us: end,
            text,
        });
        end = start;
    }
    result.reverse();
    Ok((result, diagnostics))
}
impl Project {
    /// Replace exactly one lyric layer's cues; all timestamps are relative to that scene.
    pub fn import_lrc(&self, layer_id: &str, source: &str) -> Result<Self> {
        self.import_internal(layer_id, source, false)
            .map(|(project, _)| project)
    }
    /// Returns a validated immutable revision plus diagnostics for skipped rows.
    pub fn import_lrc_with_diagnostics(
        &self,
        layer_id: &str,
        source: &str,
    ) -> Result<(Self, Vec<CoreError>)> {
        self.import_internal(layer_id, source, true)
    }
    fn import_internal(
        &self,
        layer_id: &str,
        source: &str,
        tolerant: bool,
    ) -> Result<(Self, Vec<CoreError>)> {
        let mut d = self.document.clone();
        for (si, s) in self.scenes.iter().enumerate() {
            for l in d["scenes"][si]["layers"]
                .as_array_mut()
                .expect("validated layers")
            {
                if l["id"] != layer_id {
                    continue;
                }
                if l["type"] != "lyrics" {
                    return Err(CoreError::at("layerId", "expected a lyrics layer"));
                }
                let (cues, diagnostics) = parse_internal(source, s.end - s.start, tolerant)?;
                l["cues"]=Value::Array(cues.into_iter().map(|c|serde_json::json!({
                    "id":format!("{layer_id}:{}",c.id), "startUs":c.start_us,"endUs":c.end_us,"text":c.text
                })).collect());
                return Ok((Self::from_document(d)?, diagnostics));
            }
        }
        Err(CoreError::at("layerId", "unknown layer"))
    }
}
