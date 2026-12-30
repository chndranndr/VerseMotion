use super::*;
use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    path::{Component, PathBuf},
};

/// Absolute canonical local files or unresolved relative references, by asset id.
/// Unreferenced inventory entries can be missing without losing the project model.
#[derive(Debug, Default)]
pub struct ResolvedAssets {
    pub available: BTreeMap<String, PathBuf>,
    pub missing: BTreeMap<String, PathBuf>,
}

pub(super) fn validate_relative(s: &str, p: &str) -> Result<()> {
    if s.trim().is_empty() || s.starts_with('/') || s.contains(['\\', ':', '\0']) {
        return Err(CoreError::at(
            p,
            "expected a portable relative local path, not a URL, drive or absolute path",
        ));
    }
    let mut depth = 0usize;
    for c in Path::new(s).components() {
        match c {
            Component::Normal(_) => depth += 1,
            Component::CurDir => (),
            Component::ParentDir => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| CoreError::at(p, "path escapes project root"))?
            }
            _ => return Err(CoreError::at(p, "path escapes project root")),
        }
    }
    if depth == 0 {
        return Err(CoreError::at(p, "expected a file below project root"));
    }
    Ok(())
}

/// Check *every existing prefix*, not just the final file. A missing child of an
/// outward-pointing symlink is a confinement error, never a harmless relink case.
fn local_file(root: &Path, path: &str, field: &str) -> Result<Option<PathBuf>> {
    validate_relative(path, field)?;
    let mut current = root.to_owned();
    for c in Path::new(path).components() {
        match c {
            Component::Normal(name) => {
                current.push(name);
                match fs::symlink_metadata(&current) {
                    Ok(m) if m.is_symlink() => {
                        current = fs::canonicalize(&current).map_err(|e| {
                            CoreError::at(field, format!("cannot resolve symbolic link: {e}"))
                        })?;
                    }
                    Ok(_) => (),
                    Err(e) if e.kind() == ErrorKind::NotFound => (),
                    Err(e) => return Err(CoreError::at(field, e.to_string())),
                }
            }
            Component::ParentDir => {
                current.pop();
            }
            Component::CurDir => continue,
            _ => unreachable!("relative validated above"),
        };
        if !current.starts_with(root) {
            return Err(CoreError::at(field, "resolved path escapes project root"));
        }
    }
    // Check actual OS resolution too: "missing/../x" must not silently become "x".
    match fs::canonicalize(root.join(path)) {
        Ok(real) if !real.starts_with(root) => {
            Err(CoreError::at(field, "resolved path escapes project root"))
        }
        Ok(real) if real.is_file() => Ok(Some(real)),
        Ok(_) => Err(CoreError::at(field, "expected a regular file")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(CoreError::at(field, e.to_string())),
    }
}
fn canonical_root(root: &Path) -> Result<PathBuf> {
    let r = fs::canonicalize(root).map_err(|e| CoreError::at("assetRoot", e.to_string()))?;
    if !r.is_dir() {
        return Err(CoreError::at("assetRoot", "expected a directory"));
    }
    Ok(r)
}
impl Project {
    pub fn resolve_assets(&self, root: &Path) -> Result<ResolvedAssets> {
        let root = canonical_root(root)?;
        let mut result = ResolvedAssets::default();
        for (i, a) in self.assets.iter().enumerate() {
            if let Some(real) = local_file(&root, &a.path, &format!("$.assets[{i}].path"))? {
                result.available.insert(a.id.clone(), real);
            } else {
                result.missing.insert(a.id.clone(), a.path.clone().into());
            }
        }
        Ok(result)
    }
    /// Non-destructive: only publish a new validated revision with a real local file.
    pub fn relink(&self, id: &str, new_path: &str, root: &Path) -> Result<Self> {
        let i = self
            .assets
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| CoreError::at("assetId", "unknown asset"))?;
        let p = format!("$.assets[{i}].path");
        if local_file(&canonical_root(root)?, new_path, &p)?.is_none() {
            return Err(CoreError::at(&p, "replacement file is missing"));
        }
        let mut doc = self.document.clone();
        doc["assets"][i]["path"] = Value::String(new_path.to_owned());
        Self::from_document(doc)
    }
}
