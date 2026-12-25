//! The Android app's native side. The app's window is a web page (the same one
//! the desktop app shows, laid out for a phone) and the logic behind it is the
//! desktop app's too (`host/`), running in that page. What's left for Rust is
//! what Electron's main process gets from Node: the Typst engine, files, other
//! programs (Git) and the web.
//!
//! Everything here is plain Rust that runs anywhere; `jni.rs` is the thin layer
//! the Kotlin app calls, and `examples/dev.rs` serves the same thing over HTTP
//! so the phone's interface can be worked on in a desktop browser.
//!
//! The page sends commands (`App::call`), which never block, and gets back
//! messages (`App::messages`): replies, and what programs print as they run.
//! Pictures it loads by URL (`App::picture`).

mod files;
mod pictures;
mod programs;
pub mod web;

#[cfg(target_os = "android")]
mod jni;

use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use galley_engine::Engine;
use serde::{Deserialize, Serialize};

/// Why a command failed: what to tell the user, and a code like Node's `ENOENT`
/// for the code that wants to know.
#[derive(Debug, Serialize)]
pub struct Failure {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

impl From<String> for Failure {
    fn from(error: String) -> Self {
        Self { error, code: None }
    }
}

impl From<serde_json::Error> for Failure {
    fn from(e: serde_json::Error) -> Self {
        e.to_string().into()
    }
}

impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        let code = match e.raw_os_error() {
            Some(libc::ENOENT) => Some("ENOENT"),
            Some(libc::EEXIST) => Some("EEXIST"),
            Some(libc::ENOTDIR) => Some("ENOTDIR"),
            Some(libc::EISDIR) => Some("EISDIR"),
            Some(libc::ENOTEMPTY) => Some("ENOTEMPTY"),
            Some(libc::EACCES) => Some("EACCES"),
            Some(libc::ENOSPC) => Some("ENOSPC"),
            _ => match e.kind() {
                io::ErrorKind::NotFound => Some("ENOENT"),
                io::ErrorKind::AlreadyExists => Some("EEXIST"),
                _ => None,
            },
        };
        let error = match code {
            Some("ENOSPC") => "The device's storage is full.".into(),
            _ => e.to_string(),
        };
        Self { error, code }
    }
}

pub(crate) type Answer = Result<String, Failure>;

/// Where the app keeps things.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dirs {
    /// For good.
    pub data: PathBuf,
    /// What can be made again; the system empties it when it needs the space.
    pub cache: PathBuf,
    /// Folders with fonts for Typst, the user's own first.
    pub fonts: Vec<PathBuf>,
    /// The environment for programs (Git), and for this process: where Typst's
    /// packages go follows from it.
    pub env: std::collections::BTreeMap<String, String>,
}

/// Sends messages to the page.
#[derive(Clone)]
pub(crate) struct Outbox(Sender<String>);

impl Outbox {
    /// Answers call `id` with JSON.
    fn reply(&self, id: u32, answer: Answer) {
        let _ = self.0.send(match answer {
            Ok(json) => format!(r#"{{"id":{id},"value":{json}}}"#),
            Err(failure) => {
                let failure = serde_json::to_string(&failure).unwrap_or_default();
                format!(r#"{{"id":{id},{}"#, &failure[1..])
            }
        });
    }

    /// Something that happened while call `id` runs.
    fn event(&self, id: u32, event: &impl Serialize) {
        if let Ok(json) = serde_json::to_string(event) {
            let _ = self.0.send(format!(r#"{{"id":{id},"event":{json}}}"#));
        }
    }
}

pub struct App {
    dirs: Dirs,
    engine: Engine,
    web: Arc<web::Web>,
    programs: Arc<programs::Programs>,
    outbox: Outbox,
    inbox: Mutex<Receiver<String>>,
}

impl App {
    pub fn new(dirs: Dirs) -> Self {
        for (name, value) in &dirs.env {
            std::env::set_var(name, value);
        }
        let web = Arc::new(web::Web::new(concat!("galley/", env!("CARGO_PKG_VERSION"))));
        let engine = Engine::with(web::PackageDownloader(web.clone()), dirs.fonts.clone());
        let (sender, receiver) = mpsc::channel();
        Self {
            dirs,
            engine,
            web,
            programs: Arc::default(),
            outbox: Outbox(sender),
            inbox: Mutex::new(receiver),
        }
    }

    /// Runs a command; its reply comes with `messages`. Commands of the engine
    /// reach it in the order they're called, as it needs them to; the rest run at
    /// the same time as each other.
    pub fn call(&self, id: u32, command: &str, args: &str) {
        let outbox = self.outbox.clone();
        let args = args.to_owned();
        match command {
            "programs.run" => {
                let programs = self.programs.clone();
                spawn(move || {
                    let answer = programs.run(&args, |text| outbox.event(id, &text));
                    outbox.reply(id, answer);
                });
            }
            "programs.stop" => outbox.reply(id, self.programs.stop(&args)),
            "web.fetch" => {
                let web = self.web.clone();
                spawn(move || outbox.reply(id, web.fetch(&args)));
            }
            "pictures.page" => {
                let reply = move |answer| outbox.reply(id, answer);
                self.save_page(&args, reply);
            }
            _ if files::knows(command) => {
                let command = command.to_owned();
                spawn(move || outbox.reply(id, files::run(&command, &args)));
            }
            _ => self.engine.invoke(
                command.into(),
                args,
                Box::new(move |result| outbox.reply(id, result.map_err(Failure::from))),
            ),
        }
    }

    /// Runs a command on files and waits for it: `{"value": …}` or `{"error": …}`.
    /// For the few places that have to, such as saving when the app is leaving.
    pub fn sync(&self, command: &str, args: &str) -> String {
        let answer = if files::knows(command) {
            files::run(command, args)
        } else {
            Err(format!("unknown command: {command}").into())
        };
        match answer {
            Ok(json) => format!(r#"{{"value":{json}}}"#),
            Err(failure) => serde_json::to_string(&failure).unwrap_or_default(),
        }
    }

    /// Waits for messages for the page, for up to `timeout`; returns those there
    /// are as a JSON array.
    pub fn messages(&self, timeout: Duration) -> String {
        let inbox = self.inbox.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = String::from("[");
        if let Ok(first) = inbox.recv_timeout(timeout) {
            out.push_str(&first);
            // Together, up to a size that doesn't hold the page up for long.
            while out.len() < 1 << 20 {
                let Ok(next) = inbox.try_recv() else { break };
                out.push(',');
                out.push_str(&next);
            }
        }
        out.push(']');
        out
    }

    /// Draws a page of the last compile into a file: `{ name, path }` → whether it did.
    fn save_page(&self, args: &str, reply: impl FnOnce(Answer) + Send + 'static) {
        #[derive(Deserialize)]
        struct Args {
            name: String,
            path: PathBuf,
        }
        let Args { name, path } = match serde_json::from_str(args) {
            Ok(args) => args,
            Err(e) => return reply(Err(e.into())),
        };
        let save = move |png: Option<Vec<u8>>| match png {
            Some(png) => reply(
                files::write_whole(&path, &png)
                    .map(|_| "true".into())
                    .map_err(Failure::from),
            ),
            None => reply(Ok("false".into())),
        };
        self.engine.page_png(name, Box::new(save));
    }
}

fn spawn(work: impl FnOnce() + Send + 'static) {
    std::thread::spawn(work);
}

pub(crate) fn json(value: &impl Serialize) -> Answer {
    Ok(serde_json::to_string(value)?)
}
