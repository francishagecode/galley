//! Files, for the `node:fs` the shared code asks for (see android/web/node/fs.js).

use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use base64::prelude::{Engine as _, BASE64_STANDARD};
use serde::Deserialize;
use serde_json::json;

use crate::{json, Answer};

#[derive(Deserialize)]
struct Args {
    path: PathBuf,
    #[serde(default)]
    to: PathBuf,
    /// What to write: text, or bytes in base64.
    text: Option<String>,
    bytes: Option<String>,
    /// Fail if it's there already.
    #[serde(default)]
    new: bool,
    #[serde(default)]
    recursive: bool,
    #[serde(default)]
    force: bool,
}

pub fn knows(command: &str) -> bool {
    command.starts_with("files.")
}

pub fn run(command: &str, args: &str) -> Answer {
    let args: Args = serde_json::from_str(args)?;
    let path = args.path.as_path();
    match command {
        // Bad UTF-8 becomes "\u{fffd}", as with Node.
        "files.readText" => json(&String::from_utf8_lossy(&fs::read(path)?)),
        "files.read" => json(&BASE64_STANDARD.encode(fs::read(path)?)),
        "files.write" => {
            let decoded;
            let data = match (&args.text, &args.bytes) {
                (Some(text), _) => text.as_bytes(),
                (None, Some(bytes)) => {
                    decoded = BASE64_STANDARD.decode(bytes).map_err(|e| e.to_string())?;
                    &decoded
                }
                (None, None) => &[],
            };
            if args.new {
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(path)?;
                file.write_all(data)?;
            } else {
                write_whole(path, data)?;
            }
            Ok("null".into())
        }
        "files.list" => {
            let mut entries = Vec::new();
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                entries.push(json!({
                    "name": entry.file_name().to_string_lossy(),
                    "dir": entry.file_type()?.is_dir(),
                }));
            }
            json(&entries)
        }
        "files.stat" => {
            let meta = fs::metadata(path)?;
            let modified = meta
                .modified()?
                .duration_since(UNIX_EPOCH)
                .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
            json(&json!({
                "dir": meta.is_dir(),
                "file": meta.is_file(),
                "size": meta.len(),
                "modified": modified,
                "mode": meta.permissions().mode(),
            }))
        }
        "files.makeDir" => {
            if args.recursive {
                fs::create_dir_all(path)?;
            } else {
                fs::create_dir(path)?;
            }
            Ok("null".into())
        }
        "files.remove" => {
            let removed = fs::symlink_metadata(path).and_then(|meta| {
                if !meta.is_dir() {
                    fs::remove_file(path)
                } else if args.recursive {
                    fs::remove_dir_all(path)
                } else {
                    fs::remove_dir(path)
                }
            });
            match removed {
                Err(e) if args.force && e.kind() == io::ErrorKind::NotFound => {}
                other => other?,
            }
            Ok("null".into())
        }
        "files.rename" => {
            fs::rename(path, &args.to)?;
            Ok("null".into())
        }
        "files.copy" => {
            if args.new && args.to.exists() {
                return Err(io::Error::from_raw_os_error(libc::EEXIST).into());
            }
            if path.is_dir() {
                copy_dir(path, &args.to)?;
            } else {
                fs::copy(path, &args.to)?;
            }
            Ok("null".into())
        }
        _ => Err(format!("unknown command: {command}").into()),
    }
}

/// Writes a file so that it's either as it was or as it should be. Android ends
/// apps in the background whenever it likes, maybe halfway through a write.
pub fn write_whole(path: &Path, data: &[u8]) -> io::Result<()> {
    // Through a link, to the file it stands for.
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let name = target
        .file_name()
        .ok_or_else(|| io::Error::from_raw_os_error(libc::EISDIR))?;
    if target.is_dir() {
        return Err(io::Error::from_raw_os_error(libc::EISDIR));
    }
    static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let count = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temp = target.with_file_name(format!(".{}.{count}.galley", name.to_string_lossy()));
    let written = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(data)?;
        if let Ok(meta) = fs::metadata(&target) {
            file.set_permissions(meta.permissions())?;
        }
        drop(file);
        fs::rename(&temp, &target)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}
