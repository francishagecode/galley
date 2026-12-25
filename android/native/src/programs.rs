//! Running other programs, which is to say Git (see host/spawn.js and
//! android/web/spawn.js).

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;

use base64::prelude::{Engine as _, BASE64_STANDARD};
use serde::Deserialize;
use serde_json::json;

use crate::{json, Answer, Failure};

const MAX_OUTPUT: usize = 128 << 20;

#[derive(Deserialize)]
struct RunArgs {
    /// The caller's name for this run, to stop it by.
    run: u32,
    bin: String,
    args: Vec<String>,
    cwd: PathBuf,
    env: BTreeMap<String, String>,
    /// In base64.
    #[serde(default)]
    input: String,
    /// Whether to pass on what it prints about its progress.
    #[serde(default)]
    progress: bool,
}

#[derive(Deserialize)]
struct StopArgs {
    run: u32,
}

/// The programs that are running, by the caller's name for them. `None`: to be
/// stopped as soon as it starts.
#[derive(Default)]
pub struct Programs(Mutex<HashMap<u32, Option<i32>>>);

impl Programs {
    fn running(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Option<i32>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Runs a program to its end: `{ code, stdout (base64), stderr }`.
    pub fn run(&self, args: &str, on_progress: impl Fn(String) + Send + Sync) -> Answer {
        let args: RunArgs = serde_json::from_str(args)?;
        let input = BASE64_STANDARD
            .decode(&args.input)
            .map_err(|e| e.to_string())?;
        let mut child = {
            let mut running = self.running();
            if running.remove(&args.run).is_some() {
                return Err(String::from("stopped").into());
            }
            let child = Command::new(&args.bin)
                .args(&args.args)
                .current_dir(&args.cwd)
                .env_clear()
                .envs(&args.env)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                // Its own group, so the programs it starts can be ended with it.
                .process_group(0)
                .spawn()?;
            running.insert(args.run, Some(child.id() as i32));
            child
        };
        let group = child.id() as i32;

        let mut stdin = child.stdin.take().expect("piped");
        let mut stderr = child.stderr.take().expect("piped");
        let mut stdout = child.stdout.take().expect("piped");
        let (out, err, too_large) = std::thread::scope(|scope| {
            scope.spawn(move || {
                let _ = stdin.write_all(&input); // it may not read its input
            });
            let err = scope.spawn(|| {
                let mut all = Vec::new();
                let mut buffer = [0; 4096];
                while let Ok(n @ 1..) = stderr.read(&mut buffer) {
                    all.extend_from_slice(&buffer[..n]);
                    if args.progress {
                        on_progress(String::from_utf8_lossy(&buffer[..n]).into_owned());
                    }
                }
                all
            });
            let mut out = Vec::new();
            let mut buffer = vec![0; 64 << 10];
            let mut too_large = false;
            while let Ok(n @ 1..) = stdout.read(&mut buffer) {
                if out.len() + n > MAX_OUTPUT {
                    too_large = true;
                    stop(group);
                    break;
                }
                out.extend_from_slice(&buffer[..n]);
            }
            drop(stdout);
            (out, err.join().unwrap_or_default(), too_large)
        });
        // Not waited for before it's off the list: after that, its number can
        // belong to another program.
        self.running().remove(&args.run);
        let status = child.wait()?;
        if too_large {
            return Err(Failure {
                error: "That's too large to show.".into(),
                code: Some("E2BIG"),
            });
        }
        json(&json!({
            "code": status.code(),
            "signal": status.signal(),
            "stdout": BASE64_STANDARD.encode(out),
            "stderr": String::from_utf8_lossy(&err),
        }))
    }

    /// Stops a program and those it started.
    pub fn stop(&self, args: &str) -> Answer {
        let args: StopArgs = serde_json::from_str(args)?;
        let mut running = self.running();
        match running.get(&args.run) {
            Some(Some(group)) => stop(*group),
            _ => {
                running.insert(args.run, None);
            }
        }
        Ok("null".into())
    }
}

fn stop(group: i32) {
    unsafe {
        libc::kill(-group, libc::SIGTERM);
    }
}
