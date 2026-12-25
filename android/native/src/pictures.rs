//! The pictures the page loads by URL: preview pages, thumbnails of the
//! project's images (also as they were in an earlier version) and of projects.
//! The Electron app has these in electron/main.js.

use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::web::decode;
use crate::App;

const LFS_POINTER: &[u8] = b"version https://git-lfs.github.com/spec/";

impl App {
    /// The picture at `path`, as a PNG: `page/<hash>-<width>.png`,
    /// `thumb/<name>.png`, `asset?path=…&size=…`, or
    /// `version?root=…&rev=…&path=…&size=…`. All but the last stay the same.
    pub fn picture(&self, path: &str) -> Option<Vec<u8>> {
        let (route, query) = path.split_once('?').unwrap_or((path, ""));
        let value = |name: &str| {
            query.split('&').find_map(|pair| {
                let (key, value) = pair.split_once('=')?;
                (key == name).then(|| decode(value))
            })
        };
        let size = value("size")
            .and_then(|size| size.parse().ok())
            .unwrap_or(256u32)
            .clamp(16, 2048);
        if let Some(name) = route.strip_prefix("page/") {
            return self.engine.page_png_blocking(name);
        }
        if let Some(name) = route.strip_prefix("thumb/") {
            if !is_thumbnail(name) {
                return None;
            }
            return fs::read(self.dirs.data.join("thumbnails").join(name)).ok();
        }
        match route {
            "asset" => self.asset(&PathBuf::from(value("path")?), size),
            "version" => self.version(&value("root")?, &value("rev")?, &value("path")?, size),
            _ => None,
        }
    }

    fn asset(&self, file: &Path, size: u32) -> Option<Vec<u8>> {
        let file = fs::canonicalize(file).ok()?;
        let ours = [&self.dirs.data, &self.dirs.cache]
            .into_iter()
            .filter_map(|dir| fs::canonicalize(dir).ok())
            .any(|dir| file.starts_with(dir));
        let meta = fs::metadata(&file).ok()?;
        if !ours || !meta.is_file() {
            return None;
        }
        let mut hasher = DefaultHasher::new();
        (&file, meta.len(), meta.modified().ok()).hash(&mut hasher);
        self.cached(&format!("{:016x}-{size}.png", hasher.finish()), || {
            self.engine.asset_png_blocking(file.to_str()?, size)
        })
    }

    fn version(&self, root: &str, rev: &str, file: &str, size: u32) -> Option<Vec<u8>> {
        if !is_sha(rev) && !["HEAD", ":2", ":3"].contains(&rev) {
            return None;
        }
        let name = format!("{rev}:{file}");
        let id = git(root, &["rev-parse", "--verify", "--quiet", &name], b"")?;
        let id = String::from_utf8(id).ok()?.trim().to_owned();
        if !is_sha(&id) {
            return None;
        }
        self.cached(&format!("git-{id}-{size}.png"), || {
            // Without the repository's own filters, which it may not be allowed
            // to run yet; Git LFS is the one there's a need for.
            let mut data = git(root, &["cat-file", "blob", &id], b"")?;
            if data.starts_with(LFS_POINTER) {
                data = git(root, &["lfs", "smudge"], &data)?;
            }
            // The engine reads images from disk.
            static COUNT: AtomicU32 = AtomicU32::new(0);
            let count = COUNT.fetch_add(1, Ordering::Relaxed);
            let extension = Path::new(file).extension()?.to_str()?.to_lowercase();
            let copy = self.dirs.cache.join(format!("version-{count}.{extension}"));
            fs::write(&copy, data).ok()?;
            let png = self.engine.asset_png_blocking(copy.to_str()?, size);
            let _ = fs::remove_file(&copy);
            png
        })
    }

    /// A thumbnail that was made before, or else a new one. They're in the
    /// cache folder, which the system tidies.
    fn cached(&self, name: &str, make: impl FnOnce() -> Option<Vec<u8>>) -> Option<Vec<u8>> {
        let dir = self.dirs.cache.join("images");
        let file = dir.join(name);
        if let Ok(png) = fs::read(&file) {
            return Some(png);
        }
        let png = make()?;
        let _ = fs::create_dir_all(&dir).and_then(|_| crate::files::write_whole(&file, &png));
        Some(png)
    }
}

/// Thumbnails are named by a hash, so anything else isn't one, but a way out of
/// their folder.
fn is_thumbnail(name: &str) -> bool {
    name.strip_suffix(".png")
        .is_some_and(|hash| !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn is_sha(text: &str) -> bool {
    (40..=64).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn git(root: &str, args: &[&str], input: &[u8]) -> Option<Vec<u8>> {
    let mut child = Command::new("git")
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let input = input.to_owned();
    std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let output = child.wait_with_output().ok()?;
    output.status.success().then_some(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_thumbnails_are_thumbnails() {
        assert!(is_thumbnail("5f3a09c1.png"));
        for name in ["", ".png", "../a.png", "a/b.png", "abc", "g.png", "a.png/"] {
            assert!(!is_thumbnail(name), "{name}");
        }
    }
}
