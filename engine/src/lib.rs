//! Galley's Typst engine: compiling, page rasterization, click-to-source and
//! export, independent of the app shell. The Electron app reaches it through
//! the Node native module in `native/`.
//!
//! The engine runs on its own threads, never the caller's:
//!
//! - one **compile thread** owns the Typst world, the text of every open file
//!   and the last compiled document, and handles compiles, jumps, completions
//!   and export setup in the order they arrive. Nothing else touches that state, so it
//!   needs no locks, and nothing can block a compile halfway.
//! - a **structure thread** parses text for the visual editor. It's apart from
//!   the compile thread because the editor waits for it on every keystroke,
//!   and a long document can take a while to compile.
//! - a **render pool** rasterizes preview pages, so loading page images never
//!   delays the next compile.
//! - exports, folder listings and formatting get a thread each: they're rare,
//!   and a multi-second PDF export shouldn't hold up anything else.
//! - a small **thumbnail pool** draws the project's images for the resources
//!   panel, so a folder of big scans never delays the preview's pages.
//!
//! Results come back through a callback on the thread that produced them.

mod assets;
mod compiler;
mod export;
mod find;
mod fit;
mod format;
mod fragments;
mod ide;
mod live;
mod names;
mod place;
mod raster;
mod refer;
mod search;
mod select;
mod signature;
mod structure;
mod table;
mod typst_world;
mod visual;
mod warm;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::Arc;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use compiler::{Compiler, Outcome};
use raster::PageStore;
use typst_world::SharedAssets;

pub use typst_kit::downloader::Downloader;

/// Receives a command's JSON result or error message.
pub type Reply = Box<dyn FnOnce(Result<String, String>) + Send>;
/// Receives a page image, or `None` when the page isn't from a recent compile.
pub type PngReply = Box<dyn FnOnce(Option<Vec<u8>>) + Send>;

/// Receives a binary answer for the page editor (see `live`).
pub type BytesReply = Box<dyn FnOnce(Result<Vec<u8>, String>) + Send>;

/// State the compile thread shares with the render pool.
#[derive(Default)]
pub(crate) struct Shared {
    pages: Mutex<PageStore>,
    /// The text the pages are of, and which compile that was.
    text: Mutex<(u64, Option<live::Text>)>,
    fonts: Mutex<live::Fonts>,
}

struct Job {
    command: String,
    args: String,
    reply: Respond,
}

enum Respond {
    Json(Reply),
    Bytes(BytesReply),
}

impl Respond {
    fn json(self, result: Result<String, String>) {
        match self {
            Self::Json(reply) => reply(result),
            Self::Bytes(reply) => reply(result.map(String::into_bytes)),
        }
    }
}

pub struct Engine {
    jobs: mpsc::Sender<Job>,
    structures: mpsc::Sender<Job>,
    render: rayon::ThreadPool,
    thumbnails: rayon::ThreadPool,
    shared: Arc<Shared>,
}

impl Engine {
    /// Starts the engine's threads. `user_agent` identifies the app when
    /// downloading Typst packages.
    #[cfg(feature = "system-downloader")]
    pub fn new(user_agent: &str) -> Self {
        let downloader = typst_kit::downloader::SystemDownloader::new(user_agent);
        Self::with(downloader, Vec::new())
    }

    /// Starts the engine's threads, with `downloader` for Typst packages and
    /// `font_dirs` to look for fonts in besides the system's. Font discovery
    /// takes a few hundred milliseconds and happens on the compile thread before
    /// its first job, so it never delays app startup.
    pub fn with(downloader: impl Downloader, font_dirs: Vec<PathBuf>) -> Self {
        let shared = Arc::new(Shared::default());
        let (jobs, queue) = mpsc::channel::<Job>();

        let compile_shared = shared.clone();
        std::thread::Builder::new()
            .name("galley-compile".into())
            // Typst recurses deeply on nested content; give it well over the
            // 8 MiB main-thread stack the Typst CLI compiles on.
            .stack_size(32 << 20)
            .spawn(move || {
                let assets = Arc::new(SharedAssets::new(downloader, &font_dirs));
                let mut compiler = Compiler::new(assets, compile_shared);
                for Job {
                    command,
                    args,
                    reply,
                } in queue
                {
                    if let Respond::Bytes(reply) = reply {
                        let live = AssertUnwindSafe(|| compiler.live(&args));
                        reply(catch_unwind(live).unwrap_or_else(|_| {
                            compiler.reset_world();
                            Err(crashed())
                        }));
                        compiler.tidy();
                        continue;
                    }
                    let outcome =
                        catch_unwind(AssertUnwindSafe(|| compiler.handle(&command, &args)));
                    match outcome {
                        Ok(Outcome::Done(result)) => {
                            reply.json(result);
                            compiler.tidy();
                        }
                        Ok(Outcome::Detach(work)) => {
                            std::thread::spawn(move || {
                                let result = catch_unwind(AssertUnwindSafe(work))
                                    .unwrap_or_else(|_| Err(crashed()));
                                reply.json(result)
                            });
                        }
                        Err(_) => {
                            compiler.reset_world();
                            reply.json(Err(crashed()));
                        }
                    }
                }
            })
            .expect("failed to start the compile thread");

        let (structures, queue) = mpsc::channel::<Job>();
        std::thread::Builder::new()
            .name("galley-structure".into())
            .stack_size(32 << 20)
            .spawn(move || {
                let mut structures = structure::Structures::default();
                for job in queue {
                    let result =
                        catch_unwind(AssertUnwindSafe(|| describe(&mut structures, &job.args)))
                            .unwrap_or_else(|_| Err(crashed()));
                    job.reply.json(result);
                }
            })
            .expect("failed to start the structure thread");

        // Leave a core for the compile thread and one for the app itself.
        let threads = std::thread::available_parallelism()
            .map_or(2, |n| n.get())
            .saturating_sub(2)
            .clamp(1, 6);
        let render = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("galley-render-{i}"))
            .stack_size(8 << 20)
            .build()
            .expect("failed to start the render threads");
        let thumbnails = rayon::ThreadPoolBuilder::new()
            .num_threads(2)
            .thread_name(|i| format!("galley-thumbnail-{i}"))
            .stack_size(8 << 20)
            .build()
            .expect("failed to start the thumbnail threads");

        Self {
            jobs,
            structures,
            render,
            thumbnails,
            shared,
        }
    }

    /// Runs a command by name with JSON arguments (camelCase keys, as the
    /// frontend sends them); `reply` gets the JSON result.
    pub fn invoke(&self, command: String, args: String, reply: Reply) {
        // These don't need the world, so they don't wait for a compile.
        match command.as_str() {
            "list_project_files" => {
                return aside(args, reply, |a: ListArgs| list_project_files(&a.root))
            }
            "search_projects" => return aside(args, reply, |a| Ok(search::search(&a))),
            "format_text" => return aside(args, reply, format::format),
            "check_sources" => {
                return aside(args, reply, |a: SourcesArgs| {
                    Ok(refer::check_sources(&a.text))
                })
            }
            "grow_selection" => return aside(args, reply, select::grow),
            "table_shape" => return aside(args, reply, table::shape),
            "change_table" => return aside(args, reply, table::change),
            "typst_version" => {
                return aside(args, reply, |_: serde::de::IgnoredAny| {
                    Ok(typst::utils::version().raw())
                })
            }
            _ => {}
        }
        let thread = if command == "structure" {
            &self.structures
        } else {
            &self.jobs
        };
        if let Err(mpsc::SendError(job)) = thread.send(Job {
            command,
            args,
            reply: Respond::Json(reply),
        }) {
            job.reply.json(Err("the engine has stopped".into()));
        }
    }

    /// Compiles like `compile_typst`, and answers with what the pages on screen
    /// look like now as well (see `live`).
    pub fn live(&self, args: String, reply: BytesReply) {
        if let Err(mpsc::SendError(job)) = self.jobs.send(Job {
            command: "live".into(),
            args,
            reply: Respond::Bytes(reply),
        }) {
            job.reply.json(Err("the engine has stopped".into()));
        }
    }

    /// A page of a recent compile for the page editor, drawn on the render pool:
    /// scrolling doesn't wait for a compile.
    pub fn page_view(&self, args: String, reply: BytesReply) {
        let shared = self.shared.clone();
        self.render.spawn(move || {
            let view = AssertUnwindSafe(|| compiler::page_view(&shared, &args));
            reply(catch_unwind(view).unwrap_or_else(|_| Err(crashed())))
        });
    }

    /// `live`, waiting for the result. For tests and tools.
    pub fn live_blocking(&self, args: &str) -> Result<Vec<u8>, String> {
        let (tx, rx) = mpsc::channel();
        self.live(
            args.into(),
            Box::new(move |r| {
                let _ = tx.send(r);
            }),
        );
        rx.recv().map_err(|e| e.to_string())?
    }

    /// `page_view`, waiting for the result. For tests and tools.
    pub fn page_view_blocking(&self, args: &str) -> Result<Vec<u8>, String> {
        let (tx, rx) = mpsc::channel();
        self.page_view(
            args.into(),
            Box::new(move |r| {
                let _ = tx.send(r);
            }),
        );
        rx.recv().map_err(|e| e.to_string())?
    }

    /// Renders `<hash>-<width>.png`: the page with that content hash from a
    /// recent compile, `<width>` device pixels wide. The preview shows pages as
    /// these images, so the browser decodes them off its main thread rather
    /// than parsing and painting each page's SVG there on every edit.
    pub fn page_png(&self, name: String, reply: PngReply) {
        let shared = self.shared.clone();
        self.render.spawn(move || {
            let png = raster::parse_name(&name).and_then(|(hash, width)| {
                let page = shared.pages.lock().get(hash)?;
                raster::render_png(&page, width)
            });
            reply(png)
        });
    }

    /// Renders the image file at `path` as a PNG thumbnail at most `size`
    /// pixels on its longer side; `None` when it isn't an image Typst can show.
    pub fn asset_png(&self, path: String, size: u32, reply: PngReply) {
        self.thumbnails.spawn(move || {
            let png = catch_unwind(AssertUnwindSafe(|| {
                assets::thumbnail_png(std::path::Path::new(&path), size)
            }))
            .ok()
            .flatten();
            reply(png)
        });
    }

    /// `asset_png`, waiting for the result. For tests and tools.
    pub fn asset_png_blocking(&self, path: &str, size: u32) -> Option<Vec<u8>> {
        let (tx, rx) = mpsc::channel();
        self.asset_png(
            path.into(),
            size,
            Box::new(move |png| {
                let _ = tx.send(png);
            }),
        );
        rx.recv().ok().flatten()
    }

    /// `invoke`, waiting for the result. For tests and tools.
    pub fn invoke_blocking(&self, command: &str, args: &str) -> Result<String, String> {
        let (tx, rx) = mpsc::channel();
        self.invoke(
            command.into(),
            args.into(),
            Box::new(move |result| {
                let _ = tx.send(result);
            }),
        );
        rx.recv().map_err(|e| e.to_string())?
    }

    /// `page_png`, waiting for the result. For tests and tools.
    pub fn page_png_blocking(&self, name: &str) -> Option<Vec<u8>> {
        let (tx, rx) = mpsc::channel();
        self.page_png(
            name.into(),
            Box::new(move |png| {
                let _ = tx.send(png);
            }),
        );
        rx.recv().ok().flatten()
    }
}

fn parse<'a, T: Deserialize<'a>>(args: &'a str) -> Result<T, String> {
    serde_json::from_str(args).map_err(|e| e.to_string())
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
struct SourcesArgs {
    text: String,
}

/// Answers a command on a thread of its own.
fn aside<A, R>(args: String, reply: Reply, run: fn(A) -> Result<R, String>)
where
    A: serde::de::DeserializeOwned + 'static,
    R: Serialize + 'static,
{
    let work = move || json(&run(parse(&args)?)?);
    std::thread::Builder::new()
        // For deeply nested documents, like the compile thread's.
        .stack_size(32 << 20)
        .spawn(move || {
            reply(catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(crashed())))
        })
        .expect("failed to start a thread");
}

fn crashed() -> String {
    "The Typst compiler crashed. This is a bug in Typst or Galley; \
     editing the document will try again."
        .into()
}

/// The `structure` command: what the markup in `text` is made of, or how that
/// changed `since` an earlier time.
fn describe(structures: &mut structure::Structures, args: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Args {
        text: String,
        since: Option<u64>,
        touched: Option<[u32; 2]>,
    }
    let args: Args = serde_json::from_str(args).map_err(|e| e.to_string())?;
    structures
        .update(&args.text, args.since, args.touched)
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct ListArgs {
    root: String,
}

#[derive(Serialize)]
pub struct DirEntryInfo {
    pub(crate) path: String,
    rel_path: String,
    name: String,
    pub(crate) is_dir: bool,
    /// Last modified, in milliseconds since the Unix epoch (0 if unknown).
    modified: u64,
    /// In bytes (0 for folders).
    size: u64,
}

pub fn list_project_files(root: &str) -> Result<Vec<DirEntryInfo>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    let mut out = Vec::new();
    walk_project(&root_path, &root_path, &mut out, 0)?;
    Ok(out)
}

fn walk_project(
    dir: &std::path::Path,
    root: &std::path::Path,
    out: &mut Vec<DirEntryInfo>,
    depth: usize,
) -> Result<(), String> {
    const MAX_DEPTH: usize = 8;
    const MAX_ENTRIES: usize = 4000;
    if depth > MAX_DEPTH {
        return Ok(());
    }
    let read = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    let mut entries: Vec<_> = read.filter_map(|r| r.ok()).collect();
    entries.sort_by(|a, b| {
        let af = a.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let bf = b.file_type().map(|t| t.is_dir()).unwrap_or(false);
        // dirs first, then alpha by name (case-insensitive)
        bf.cmp(&af).then_with(|| {
            let na = a.file_name().to_string_lossy().to_lowercase();
            let nb = b.file_name().to_string_lossy().to_lowercase();
            na.cmp(&nb)
        })
    });
    for entry in entries {
        if out.len() >= MAX_ENTRIES {
            return Ok(());
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if matches!(
            name.as_str(),
            "node_modules" | "target" | "dist" | "build" | "__pycache__"
        ) {
            continue;
        }
        let path = entry.path();
        let is_dir = match entry.file_type() {
            Ok(t) => t.is_dir(),
            Err(_) => continue,
        };
        let meta = entry.metadata().ok();
        let modified = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let size = meta.as_ref().filter(|m| m.is_file()).map_or(0, |m| m.len());
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/"); // as paths are written in Typst, on Windows too
        out.push(DirEntryInfo {
            path: path.to_string_lossy().into_owned(),
            rel_path: rel,
            name,
            is_dir,
            modified,
            size,
        });
        if is_dir {
            walk_project(&path, root, out, depth + 1)?;
        }
    }
    Ok(())
}
