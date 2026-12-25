//! The compile thread's state: the Typst world, the text of every file open
//! in the editor, and the last compiled document. Only the compile thread
//! touches it, so none of it needs a lock.

use std::collections::{BTreeMap, HashMap};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use typst::diag::{Severity, SourceDiagnostic, SourceResult, Warned};
use typst::introspection::PagedPosition;
use typst::layout::{Abs, Frame, FrameItem, Point, Transform};
use typst::syntax::package::PackageSpec;
use typst::syntax::{DiagSpan, FileId, LinkedNode, Side, Source, Span, SyntaxKind, VirtualRoot};
use typst::{World, WorldExt};
use typst_bundle::Bundle;
use typst_html::HtmlDocument;
use typst_layout::{Page, PagedDocument};

use crate::find::FindArgs;
use crate::fit::{self, Fit};
use crate::typst_world::{untitled_id, EditorWorld, Package, ProjectOptions, SharedAssets};
use crate::visual::{self, ImageOp, Target};
use crate::{export, find, fragments, ide, live, names, place, refer, signature, warm, Shared};

/// Work the compile thread hands off to another thread, so a long export
/// doesn't hold up the live preview.
pub type Detached = Box<dyn FnOnce() -> Result<String, String> + Send>;

pub enum Outcome {
    Done(Result<String, String>),
    Detach(Detached),
}

// ---------------------------------------------------------------------------
// Requests and results (camelCase in, snake_case out, as the frontend uses).

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompileArgs {
    /// Changes whenever the frontend starts over (opens a project, say): the
    /// engine then forgets every file it was sent before.
    pub session: u64,
    /// The project folder; `None` for an untitled document.
    pub root: Option<String>,
    /// The file to compile; `None` for the untitled document.
    pub entry: Option<String>,
    /// Open files whose text changed since the last request.
    #[serde(default)]
    pub files: Vec<FileUpdate>,
    /// Lays it out for a screen of this size, not for the document's own paper.
    pub fit: Option<Fit>,
    #[serde(default)]
    pub options: ProjectOptions,
    /// Takes the files' text without compiling: the frontend wants to ask
    /// something about it, and that shouldn't wait for the preview.
    #[serde(default)]
    pub text_only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileUpdate {
    /// `None` for the untitled document.
    pub path: Option<String>,
    pub full_source: Option<String>,
    pub patches: Option<Vec<Patch>>,
    pub base_hash: Option<String>,
}

#[derive(Deserialize)]
pub struct Patch {
    from: u32,
    to: u32,
    insert: String,
}

#[derive(Serialize)]
pub struct PageData {
    /// Content hash; also names the page's image in the `galley-page:` scheme.
    hash: String,
    width_pt: f64,
    height_pt: f64,
}

#[derive(Serialize, Default)]
pub struct CompileTiming {
    apply_ms: u64,
    compile_ms: u64,
    pages_ms: u64,
    total_ms: u64,
}

#[derive(Serialize)]
pub struct FileHash {
    path: Option<String>,
    hash: String,
}

#[derive(Serialize)]
pub struct Diagnostic {
    severity: &'static str,
    message: String,
    hints: Vec<String>,
    /// The project file it points into, or `None` (see `untitled` and `file`).
    path: Option<String>,
    /// Points into the untitled document.
    untitled: bool,
    /// A name for the file it points into, for display: a project-relative
    /// path, or a package path like `@preview/name:1.0.0/lib.typ`.
    file: Option<String>,
    /// UTF-16 offsets (JavaScript string indices) in that file.
    from: Option<u32>,
    to: Option<u32>,
    /// 1-based.
    line: Option<u32>,
    column: Option<u32>,
}

#[derive(Serialize, Default)]
pub struct CompileResult {
    success: bool,
    pages: Vec<PageData>,
    diagnostics: Vec<Diagnostic>,
    /// The engine's hash of each file sent, to base the next patches on.
    hashes: Vec<FileHash>,
    /// Files whose patches didn't apply; send them again in full. Nothing was
    /// compiled when this isn't empty.
    resync: Vec<Option<String>>,
    /// Project files this compile read as Typst source: the entry and what it
    /// imports or includes.
    sources: Vec<String>,
    /// The pages are laid out as `fit` asked for. They aren't when the document can't
    /// be, as it counts on its paper.
    fitted: bool,
    /// What most of the first pages is written in, such as "de" or "en-GB", if the
    /// document says so.
    language: Option<String>,
    timing: CompileTiming,
}

#[derive(Serialize)]
pub struct DocPosition {
    /// 0-based page index.
    page: usize,
    /// In points from the page's top left; `y` is the text's baseline.
    x: f64,
    y: f64,
    /// The text's font size in points, when the position is on text.
    size: Option<f64>,
}

#[derive(Serialize, Default)]
pub struct JumpResult {
    found: bool,
    /// The project file the click came from; `None` with `untitled` for the
    /// untitled document.
    path: Option<String>,
    untitled: bool,
    /// UTF-16 offset (what CodeMirror uses).
    offset_utf16: Option<u32>,
    line: Option<u32>,
    column: Option<u32>,
    /// A link to an outside URL.
    url: Option<String>,
    /// A link to somewhere else in the document.
    position: Option<DocPosition>,
}

// ---------------------------------------------------------------------------

#[derive(Default)]
struct SyncState {
    utf16: Vec<u16>,
    text: Arc<str>,
    hash: u64,
}

pub struct Compiler {
    assets: Arc<SharedAssets>,
    shared: Arc<Shared>,
    session: Option<u64>,
    /// Open files' text by path ("" for the untitled document).
    files: HashMap<String, SyncState>,
    world: Option<EditorWorld>,
    world_root: Option<PathBuf>,
    document: Option<Arc<PagedDocument>>,
    /// The document is of the files' text as it is now: the last compile worked.
    current: bool,
    /// The file that was compiled with a ghost in it (see `live::GHOST`).
    ghosted: Option<String>,
    /// That file's text has it too, rather than just the document.
    ghost_shown: bool,
    /// What was compiled last: the folder and the file.
    target: (Option<String>, Option<String>),
    /// The pieces a fitted document is shown in: the page each is from, and its top.
    slices: Vec<(usize, Abs)>,
    /// The size of the body text of the last fitted document.
    body_text: f64,
    /// The file `document` was made from.
    document_main: Option<FileId>,
    /// How long that took.
    compile_ms: u64,
    /// The project files `document` was made from.
    sources: Vec<FileId>,
    /// How long the compiles that failed took since old results were last
    /// forgotten.
    failed_ms: u64,
    /// What's left for `tidy`: the document before, and whether the last
    /// compile succeeded and how long it took.
    outdated: Option<Arc<PagedDocument>>,
    untidy: Option<(bool, u64)>,
    /// Typst Universe's packages, once the frontend sent the list of them.
    package_index: Vec<Package>,
    /// Those and the ones on this machine; listed when first needed.
    packages: Option<Arc<Vec<Package>>>,
}

/// How much is written in a file, in part of it and in the whole document.
#[derive(Serialize)]
struct Counts {
    file: ide::Count,
    selection: Option<ide::Count>,
    document: ide::Count,
}

/// Where to put a ghost: the file, and where in it in UTF-16 units.
type Ghost = Option<(String, u32)>;

const UNTITLED_KEY: &str = "";

impl Compiler {
    pub fn new(assets: Arc<SharedAssets>, shared: Arc<Shared>) -> Self {
        Self {
            assets,
            shared,
            session: None,
            files: HashMap::new(),
            world: None,
            world_root: None,
            document: None,
            current: false,
            ghosted: None,
            ghost_shown: false,
            target: (None, None),
            slices: Vec::new(),
            body_text: fit::USUAL_TEXT,
            document_main: None,
            compile_ms: 0,
            sources: vec![],
            failed_ms: 0,
            outdated: None,
            untidy: None,
            package_index: vec![],
            packages: None,
        }
    }

    /// Forgets the world, e.g. after a panic left it in an unknown state. The
    /// files' text survives, so the next compile rebuilds it as it was.
    pub fn reset_world(&mut self) {
        self.world = None;
        self.world_root = None;
        self.document = None;
        self.current = false;
    }

    pub fn handle(&mut self, command: &str, args: &str) -> Outcome {
        fn parse<'a, T: Deserialize<'a>>(args: &'a str) -> Result<T, String> {
            serde_json::from_str(args).map_err(|e| e.to_string())
        }
        fn json<T: Serialize>(value: T) -> Result<String, String> {
            serde_json::to_string(&value).map_err(|e| e.to_string())
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ClickArgs {
            page_index: usize,
            x: f64,
            y: f64,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CursorArgs {
            path: Option<String>,
            offset_utf16: u32,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CompleteArgs {
            path: Option<String>,
            offset_utf16: u32,
            #[serde(default)]
            explicit: bool,
        }
        #[derive(Deserialize)]
        struct CountArgs {
            path: Option<String>,
            /// UTF-16 offsets of what's selected.
            selection: Option<(u32, u32)>,
        }
        #[derive(Deserialize)]
        struct PackageArgs {
            /// Like "@preview/cetz:0.4.2".
            spec: String,
        }

        #[derive(Deserialize)]
        struct IndexArgs {
            /// The file it was downloaded to.
            file: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct PageArgs {
            page_index: usize,
        }
        #[derive(Deserialize)]
        struct FragmentArgs {
            path: Option<String>,
            /// The engine's hash of the text that the offsets are in.
            hash: Option<String>,
            items: Vec<fragments::Request>,
        }
        #[derive(Deserialize)]
        struct LetterArgs {
            font: usize,
            chars: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct AssetArgs {
            file: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct InsertArgs {
            path: Option<String>,
            offset: u32,
            container: [u32; 2],
            text: String,
            select_at: Option<u32>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ImageEditArgs {
            target: Target,
            edit: ImageOp,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct RenameArgs {
            path: Option<String>,
            offset_utf16: u32,
            to: String,
        }
        /// A part of a file, as UTF-16 offsets.
        #[derive(Deserialize)]
        struct PartArgs {
            path: String,
            from: usize,
            to: usize,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ExportArgs {
            /// The file to export; what was compiled last if it's `None`.
            entry: Option<String>,
            format: String,
            path: String,
            ppi: Option<f32>,
            #[serde(default)]
            pdf_standards: Vec<typst_pdf::PdfStandard>,
            pdf_tagged: Option<bool>,
            #[serde(default)]
            pretty: bool,
            /// Which pages, like "1-3, 5, 8-"; all of them when left out.
            pages: Option<String>,
        }

        // What's asked about a file is about its text without the ghost.
        if matches!(
            command,
            "places_around"
                | "complete"
                | "hover"
                | "signature"
                | "find_definition"
                | "find_uses"
                | "rename_uses"
                | "find_ties"
                | "count_words"
                | "count_sections"
        ) {
            self.hide_ghost();
        }
        let result = match command {
            "compile_typst" => parse(args).and_then(|a| json(self.compile(a, None)?)),
            "letters" => parse(args).and_then(|a: LetterArgs| {
                json(live::letters(&self.shared.fonts.lock(), a.font, &a.chars))
            }),
            "jump_from_click" => parse(args)
                .and_then(|a: ClickArgs| json(self.jump_from_click(a.page_index, a.x, a.y)?)),
            "jump_from_cursor" => parse(args).and_then(|a: CursorArgs| {
                json(self.jump_from_cursor(a.path.as_deref(), a.offset_utf16)?)
            }),
            "places_around" => parse(args).and_then(|a: CursorArgs| {
                let (_, source) = self.source(a.path.as_deref())?;
                let cursor = source.lines().utf16_to_byte(a.offset_utf16 as usize);
                let mut places = match (&self.document, cursor) {
                    (Some(doc), Some(cursor)) => place::around(doc, &source, cursor),
                    _ => vec![],
                };
                for place in &mut places {
                    let shown = self.shown(DocPosition {
                        page: place.page,
                        x: place.x,
                        y: place.y,
                        size: None,
                    });
                    (place.page, place.y) = (shown.page, shown.y);
                }
                json(places)
            }),
            "complete" => parse(args).and_then(|a: CompleteArgs| {
                let packages = self.packages.get_or_insert_with(|| {
                    Arc::new(ide::packages(&self.assets, &self.package_index))
                });
                if let Some(world) = &mut self.world {
                    world.set_packages(packages.clone());
                }
                let (world, source) = self.source(a.path.as_deref())?;
                let doc = self.document.as_deref();
                json(ide::complete(
                    world,
                    doc,
                    &source,
                    a.offset_utf16,
                    a.explicit,
                ))
            }),
            "hover" => parse(args).and_then(|a: CursorArgs| {
                let (world, source) = self.source(a.path.as_deref())?;
                let doc = self.document.as_deref();
                json(ide::hover(world, doc, &source, a.offset_utf16))
            }),
            "signature" => parse(args).and_then(|a: CursorArgs| {
                let (world, source) = self.source(a.path.as_deref())?;
                json(signature::signature(world, &source, a.offset_utf16))
            }),
            "find_definition" => parse(args).and_then(|a: CursorArgs| {
                let (world, source) = self.source(a.path.as_deref())?;
                let doc = self.document.as_deref();
                json(ide::definition(world, doc, &source, a.offset_utf16))
            }),
            "find_uses" => parse(args).and_then(|a: CursorArgs| {
                json(
                    self.with_uses(a.path.as_deref(), a.offset_utf16, |world, _, _, found| {
                        Ok(names::describe(world, found))
                    })?,
                )
            }),
            "rename_uses" => parse(args).and_then(|a: RenameArgs| {
                let files = |world: &EditorWorld, files: &[FileId], source: &Source, found: &_| {
                    names::rename(world, files, &self.sources, source, found, a.to.trim())
                };
                match self.with_uses(a.path.as_deref(), a.offset_utf16, files)? {
                    Some(edits) => json(edits),
                    None => Err("There's no name here.".into()),
                }
            }),
            "find_ties" => parse(args).and_then(|a: PartArgs| {
                let (world, source) = self.source(Some(&a.path))?;
                let at = |offset| source.lines().utf16_to_byte(offset);
                let (Some(from), Some(to)) = (at(a.from), at(a.to)) else {
                    return Err("that's past the end of the file".into());
                };
                json(names::ties(world, &source, from..to))
            }),
            "document_outline" => self
                .compiled()
                .and_then(|(world, doc)| json(ide::outline(world, doc))),
            "list_references" => self
                .compiled()
                .and_then(|(world, doc)| json(refer::list(world, doc))),
            "count_words" => parse(args)
                .and_then(|a: CountArgs| json(self.count_words(a.path.as_deref(), a.selection)?)),
            "count_sections" => self
                .compiled()
                .and_then(|(world, _)| json(ide::sections(world))),
            "find_in_pages" if self.is_fitted() => self.printed().map(|_| String::new()),
            "find_in_pages" => match (parse::<FindArgs>(args), &self.document) {
                (Ok(args), Some(doc)) => {
                    let doc = doc.clone();
                    return Outcome::Detach(Box::new(move || json(find::find(&doc, &args))));
                }
                (Err(e), _) => Err(e),
                (_, None) => Err("nothing compiled yet".into()),
            },
            "page_text" => parse(args).and_then(|a: PageArgs| {
                let (_, doc) = self.printed()?;
                json(find::page_text(doc, a.page_index)?)
            }),
            // Where a package is on disk, once it's been downloaded.
            "obtain_package" => match parse(args) {
                Ok(PackageArgs { spec }) => {
                    let assets = self.assets.clone();
                    return Outcome::Detach(Box::new(move || {
                        let spec: PackageSpec = spec.parse().map_err(|e| format!("{e}"))?;
                        let root = assets.packages.obtain(&spec).map_err(|e| e.to_string())?;
                        json(root.path())
                    }));
                }
                Err(e) => Err(e),
            },
            "list_symbols" => json(ide::symbols()),
            "set_package_index" => parse(args).and_then(|a: IndexArgs| {
                let text = std::fs::read_to_string(&a.file).map_err(|e| e.to_string())?;
                self.package_index = ide::parse_index(&text)?;
                self.packages = None;
                json(self.package_index.len())
            }),
            "page_layout" => parse(args).and_then(|a: PageArgs| {
                let (world, doc) = self.printed()?;
                json(visual::page_layout(world, doc, a.page_index)?)
            }),
            "fragments" => parse(args).and_then(|a: FragmentArgs| {
                let (world, doc) = self.printed()?;
                let sync = self.files.get(a.path.as_deref().unwrap_or_default());
                let hash = sync.map(|s| format!("{:016x}", s.hash));
                if !self.current || a.hash.is_some_and(|h| Some(h) != hash) {
                    return Err("stale".into());
                }
                json(fragments::fragments(
                    world,
                    doc,
                    a.path.as_deref(),
                    &a.items,
                )?)
            }),
            "find_image" => parse(args).and_then(|target: Target| {
                let (world, doc) = self.printed()?;
                json(visual::find_image(world, doc, &target))
            }),
            "asset_uses" => parse(args).and_then(|a: AssetArgs| {
                let (world, doc) = self.printed()?;
                json(visual::asset_uses(world, doc, &a.file))
            }),
            "insert_block" => parse(args).and_then(|a: InsertArgs| {
                let (world, _) = self.printed()?;
                json(visual::insert_block(
                    world,
                    a.path.as_deref(),
                    a.offset,
                    a.container,
                    &a.text,
                    a.select_at,
                )?)
            }),
            "edit_image" => parse(args).and_then(|a: ImageEditArgs| {
                let (world, _) = self.printed()?;
                json(visual::edit_image(world, &a.target, a.edit)?)
            }),
            "export_document" => {
                let work = parse::<ExportArgs>(args).and_then(|a| {
                    let request = export::Request {
                        format: a.format.to_lowercase(),
                        path: a.path,
                        ppi: a.ppi,
                        pdf_standards: a.pdf_standards,
                        pdf_tagged: a.pdf_tagged.unwrap_or(true),
                        pretty: a.pretty,
                        pages: a.pages.filter(|p| !p.trim().is_empty()),
                    };
                    self.export(a.entry.as_deref(), request)
                });
                return match work {
                    Ok(work) => Outcome::Detach(work),
                    Err(e) => Outcome::Done(Err(e)),
                };
            }
            other => Err(format!("unknown command: {other}")),
        };
        Outcome::Done(result)
    }

    pub fn compile(&mut self, args: CompileArgs, ghost: Ghost) -> Result<CompileResult, String> {
        let t_total = Instant::now();
        self.target = (args.root.clone(), args.entry.clone());

        // A new session starts from what's on disk.
        if self.session != Some(args.session) {
            self.session = Some(args.session);
            self.files.clear();
            self.packages = None;
            // Another project's, perhaps: nothing may be asked of it, or exported.
            self.document = None;
            self.slices.clear();
            self.sources.clear();
            if let Some(world) = &mut self.world {
                world.clear_overlays();
            }
        }

        // ---- Bring the open files' text up to date.
        let t_apply = Instant::now();
        let mut hashes = Vec::new();
        let mut resync = Vec::new();
        let mut changed = Vec::new();
        for update in args.files {
            let key = update.path.clone().unwrap_or_default();
            let sync = self.files.entry(key.clone()).or_default();
            if let Some(full) = update.full_source {
                sync.utf16 = full.encode_utf16().collect();
                sync.text = full.into();
            } else if let Some(patches) = update.patches {
                let base = update
                    .base_hash
                    .as_deref()
                    .and_then(|s| u64::from_str_radix(s, 16).ok());
                if base != Some(sync.hash) {
                    resync.push(update.path);
                    continue;
                }
                apply_patches(&mut sync.utf16, patches)?;
                sync.text = String::from_utf16(&sync.utf16)
                    .map_err(|e| e.to_string())?
                    .into();
            } else {
                return Err("a file update needs fullSource or patches".into());
            }
            sync.hash = fast_hash(&sync.utf16[..]);
            hashes.push(FileHash {
                path: update.path,
                hash: format!("{:016x}", sync.hash),
            });
            changed.push(key);
        }

        // ---- The world for this folder, with the open files in it.
        let root = args.root.map(PathBuf::from);
        if self.world.is_none() || self.world_root != root {
            let mut world = EditorWorld::new(root.clone(), self.assets.clone());
            for (key, sync) in &self.files {
                if let Some(id) = file_id(&world, key) {
                    world.set_overlay(id, sync.text.clone());
                }
            }
            self.world = Some(world);
            self.world_root = root;
        } else if let Some(world) = &mut self.world {
            for key in &changed {
                if let Some(id) = file_id(world, key) {
                    world.set_overlay(id, self.files[key].text.clone());
                }
            }
        }
        // The ghost goes from where it was to where it is.
        self.hide_ghost();
        if !args.text_only {
            self.ghosted = None;
        }
        let world = self.world.as_mut().expect("world was just set");
        if let Some((key, at)) = ghost {
            let id = file_id(world, &key);
            let sync = self
                .files
                .get(&key)
                .filter(|s| at as usize <= s.utf16.len());
            if let (Some(id), Some(sync)) = (id, sync) {
                let mut text = sync.utf16.clone();
                text.insert(at as usize, live::GHOST as u16);
                world.set_overlay(id, String::from_utf16_lossy(&text).into());
                self.ghosted = Some(key);
                self.ghost_shown = true;
            }
        }
        let apply_ms = t_apply.elapsed().as_millis() as u64;

        if !resync.is_empty() {
            return Ok(CompileResult {
                hashes,
                resync,
                ..Default::default()
            });
        }

        let world = self.world.as_mut().expect("world was just set");
        let main = match &args.entry {
            None => untitled_id(),
            Some(entry) => world
                .id_for_path(Path::new(entry))
                .ok_or_else(|| format!("{entry} is outside the project folder"))?,
        };
        world.set_main(main);
        world.set_options(args.options);
        if args.text_only {
            world.text_changed();
            self.current &= changed.is_empty();
            return Ok(CompileResult {
                hashes,
                ..Default::default()
            });
        }
        world.reset();
        self.current = false;

        // ---- Compile.
        let t_compile = Instant::now();
        let fitted = args
            .fit
            .and_then(|fit| compile_fitted(world, fit, &mut self.body_text));
        let is_fitted = fitted.is_some();
        // What was laid out for a screen says little about the paper.
        let last = self.document.as_deref().filter(|_| self.slices.is_empty());
        let warned = fitted.unwrap_or_else(|| {
            world.set_paper(None);
            warm::compile(&*world, last)
        });
        let compile_ms = t_compile.elapsed().as_millis() as u64;

        let read = world.dependencies();
        let sources = read
            .iter()
            .filter_map(|id| world.path_for_id(*id))
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let mut diagnostics: Vec<Diagnostic> = warned
            .warnings
            .iter()
            .map(|d| diagnostic(world, d))
            .collect();

        let mut result = CompileResult {
            hashes,
            sources,
            fitted: is_fitted,
            ..Default::default()
        };
        let mut pages_ms = 0;
        match warned.output {
            Ok(doc) => {
                // Pages are only identified here; the preview fetches the ones it
                // hasn't seen as images, rasterized on demand.
                let t_pages = Instant::now();
                self.slices.clear();
                let mut pieces = vec![];
                if is_fitted {
                    for slice in fit::slices(&doc) {
                        pieces.push(slice.piece);
                        self.slices.push((slice.page, slice.top));
                    }
                }
                let pages: &[Page] = if is_fitted { &pieces } else { doc.pages() };
                result.pages = pages
                    .par_iter()
                    .map(|p| PageData {
                        hash: format!("{:032x}", typst::utils::hash128(p)),
                        width_pt: p.frame.width().to_pt(),
                        height_pt: p.frame.height().to_pt(),
                    })
                    .collect();
                let hashes = result.pages.iter().map(|p| p.hash.clone());
                let store = hashes.zip(pages.iter().cloned()).collect();
                self.shared.pages.lock().replace(store);
                // Typst takes a text to be in English where nothing says otherwise.
                let says_english = |id: &FileId| {
                    let source = world.source(*id);
                    world
                        .path_for_id(*id)
                        .is_some_and(|path| path.extension() == Some("typ".as_ref()))
                        && source.is_ok_and(|source| sets_english(source.text()))
                };
                result.language = language_of(doc.pages().iter().map(|page| &page.frame))
                    .filter(|language| language != "en" || read.iter().any(says_english));
                self.sources = read;
                pages_ms = t_pages.elapsed().as_millis() as u64;
                self.outdated = self.document.replace(Arc::new(doc));
                self.document_main = Some(main);
                self.compile_ms = compile_ms;
                self.current = self.ghosted.is_none();
                result.success = true;
            }
            Err(errors) => {
                // Errors first: they're what the user needs to see.
                let mut all: Vec<Diagnostic> =
                    errors.iter().map(|d| diagnostic(world, d)).collect();
                all.append(&mut diagnostics);
                diagnostics = all;
            }
        }
        self.untidy = Some((result.success, compile_ms));
        result.diagnostics = diagnostics;
        result.timing = CompileTiming {
            apply_ms,
            compile_ms,
            pages_ms,
            total_ms: t_total.elapsed().as_millis() as u64,
        };
        Ok(result)
    }

    /// Gives the file with a ghost its own text again, though the document was
    /// still made with it.
    fn hide_ghost(&mut self) {
        if !std::mem::take(&mut self.ghost_shown) {
            return;
        }
        if let (Some(key), Some(world)) = (&self.ghosted, &mut self.world) {
            if let (Some(id), Some(sync)) = (file_id(world, key), self.files.get(key)) {
                world.set_overlay(id, sync.text.clone());
                world.text_changed();
            }
        }
    }

    /// The `live` command: a compile, with what the page editor needs of it.
    pub fn live(&mut self, args: &str) -> Result<Vec<u8>, String> {
        #[derive(Deserialize)]
        struct Args {
            #[serde(flatten)]
            compile: CompileArgs,
            /// The file that is edited, whose text the pages' text comes from.
            path: Option<String>,
            ghost: Option<u32>,
            shown: Vec<live::Shown>,
        }
        let args: Args = serde_json::from_str(args).map_err(|e| e.to_string())?;
        let key = args.path.unwrap_or_default();
        let ghost = args.ghost.map(|at| (key.clone(), at));
        let old = |shown: &live::Shown| {
            let hash = shown.hash.as_ref()?;
            self.shared.pages.lock().get(hash)
        };
        let old: Vec<_> = args.shown.iter().map(old).collect();

        let result = self.compile(args.compile, ghost)?;

        let mut answer = live::Answer::default();
        let mut views = vec![];
        let t_views = Instant::now();
        let mut version = self.shared.text.lock().0;
        if let (true, Some(world), Some(doc)) = (result.success, &self.world, &self.document) {
            version += 1;
            let text = file_id(world, &key).and_then(|id| {
                Some(live::Text {
                    id,
                    source: world.source(id).ok()?,
                    ghost: args.ghost.filter(|_| self.ghosted.is_some()),
                })
            });
            *self.shared.text.lock() = (version, text.clone());
            for (shown, old) in args.shown.iter().zip(&old) {
                let Some(page) = doc.pages().get(shown.index) else {
                    continue;
                };
                views.push(live::view(
                    &mut answer,
                    &self.shared.fonts,
                    shown,
                    &result.pages[shown.index].hash,
                    page,
                    old.as_ref(),
                    text.as_ref(),
                ));
            }
        }
        #[derive(Serialize)]
        struct Header {
            #[serde(flatten)]
            result: CompileResult,
            /// Which text the layers are of.
            version: u64,
            views: Vec<live::View>,
            views_ms: f64,
        }
        answer.finish(&Header {
            result,
            version,
            views,
            views_ms: t_views.elapsed().as_secs_f64() * 1000.0,
        })
    }

    /// What a compile leaves to be cleared away. It can take a tenth as long as
    /// the compile, so it's done once the preview has its answer.
    pub fn tidy(&mut self) {
        self.outdated = None;
        if let Some((success, compile_ms)) = self.untidy.take() {
            self.forget_unused(success, compile_ms);
        }
    }

    /// Has Typst forget results that the last few compiles didn't use. It keeps
    /// all of them otherwise, and in a long document each keystroke makes a
    /// hundred megabytes of new ones.
    fn forget_unused(&mut self, success: bool, compile_ms: u64) {
        let pages = self.document.as_ref().map_or(1, |doc| doc.pages().len());
        // Shorter documents can keep more, for going back and forth between two.
        let mut compiles = (300 / pages.max(1)).clamp(1, 30);
        if !success {
            // A compile that stops at an error doesn't get to most of them, and
            // they're needed once it's fixed. Usually it stops early and leaves
            // little behind; what there is grows with the time it took.
            self.failed_ms += compile_ms;
            if self.failed_ms < 5 * self.compile_ms.max(200) {
                return;
            }
            compiles += 2;
        }
        self.failed_ms = 0;
        // Through `typst`, so it's the same version of comemo, and the same cache.
        typst::comemo::evict(compiles);
    }

    /// The world and document of the last successful compile.
    fn compiled(&self) -> Result<(&EditorWorld, &PagedDocument), String> {
        match (&self.world, &self.document) {
            (Some(world), Some(doc)) => Ok((world, doc)),
            _ => Err("nothing compiled yet".into()),
        }
    }

    /// The same, if it was for the document's own paper. A fitted one isn't there
    /// to be worked on.
    fn printed(&self) -> Result<(&EditorWorld, &PagedDocument), String> {
        match (&self.world, &self.document) {
            _ if self.is_fitted() => Err("the document isn't shown on its own paper".into()),
            (Some(world), Some(doc)) => Ok((world, doc)),
            _ => Err("nothing compiled yet".into()),
        }
    }

    /// Whether the last compiled document is laid out for a screen.
    fn is_fitted(&self) -> bool {
        !self.slices.is_empty()
    }

    /// Where a place on a page of the document is on the pages shown.
    fn shown(&self, mut pos: DocPosition) -> DocPosition {
        let above = |&(page, top): &(usize, Abs)| (page, top.to_pt()) <= (pos.page, pos.y);
        if let Some(piece) = self.slices.iter().rposition(above) {
            pos.y -= self.slices[piece].1.to_pt();
            pos.page = piece;
        }
        pos
    }

    /// A file's text as of the last compile, and the world it's in. Unlike
    /// `compiled`, this is there after a compile failed, which is the usual
    /// state of things while something is being typed.
    fn source(&self, path: Option<&str>) -> Result<(&EditorWorld, Source), String> {
        let world = self.world.as_ref().ok_or("nothing compiled yet")?;
        let id = file_id(world, path.unwrap_or(UNTITLED_KEY))
            .ok_or("the file is outside the project folder")?;
        let source = world.source(id).map_err(|e| e.to_string())?;
        Ok((world, source))
    }

    /// Finds the label or name at an offset of a file everywhere in the project,
    /// and gives it to `with`, along with the project's files. `None` if there's
    /// nothing of the kind there.
    fn with_uses<T>(
        &self,
        path: Option<&str>,
        offset: u32,
        with: impl Fn(&EditorWorld, &[FileId], &Source, &names::Found) -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        let (world, source) = self.source(path)?;
        let cursor = source.lines().utf16_to_byte(offset as usize);
        let cursor = cursor.ok_or("that's past the end of the file")?;
        let mut files = vec![source.id()];
        if path.is_some() {
            let all = crate::list_project_files(&world.root().to_string_lossy())?;
            let typst = all.iter().filter(|f| !f.is_dir && f.name.ends_with(".typ"));
            files.extend(typst.filter_map(|f| world.id_for_path(Path::new(&f.path))));
            files.sort_by_key(|id| world.path_for_id(*id));
            files.dedup();
        }
        names::find(world, &files, &self.sources, &source, cursor)
            .map(|found| with(world, &files, &source, &found))
            .transpose()
    }

    fn count_words(
        &self,
        path: Option<&str>,
        selection: Option<(u32, u32)>,
    ) -> Result<Counts, String> {
        let (world, source) = self.source(path)?;
        let count = |source: &Source| ide::count_words(source.root(), 0..source.text().len());
        let mut document = ide::Count::default();
        for &id in &self.sources {
            let is_typst = id.vpath().extension() == Some("typ");
            if id == untitled_id() || (is_typst && matches!(id.root(), VirtualRoot::Project)) {
                if let Ok(source) = world.source(id) {
                    document += count(&source);
                }
            }
        }
        let selection = selection.and_then(|(from, to)| {
            let from = source.lines().utf16_to_byte(from as usize)?;
            let to = source.lines().utf16_to_byte(to as usize)?;
            Some(ide::count_words(source.root(), from..to))
        });
        Ok(Counts {
            file: count(&source),
            selection,
            document,
        })
    }

    pub fn jump_from_click(&self, page_index: usize, x: f64, y: f64) -> Result<JumpResult, String> {
        let world = self.world.as_ref().ok_or("nothing compiled yet")?;
        let doc = self.document.as_ref().ok_or("nothing compiled yet")?;
        let (page, top) = match self.slices.get(page_index) {
            Some(&slice) => slice,
            None => (page_index, Abs::zero()),
        };
        if page >= doc.pages().len() {
            return Err(format!("page {page_index} out of range"));
        }
        let click = PagedPosition {
            page: NonZeroUsize::new(page + 1).expect("not zero"),
            point: Point::new(Abs::pt(x), top + Abs::pt(y)),
        };
        let Some(jump) = typst_ide::jump_from_click(world, &**doc, &click) else {
            return Ok(JumpResult::default());
        };
        Ok(match jump {
            typst_ide::Jump::File(id, byte_offset) => {
                if !matches!(id.root(), VirtualRoot::Project) {
                    return Ok(JumpResult::default());
                }
                let source = world.source(id).map_err(|e| e.to_string())?;
                let lines = source.lines();
                let byte_offset = byte_offset.min(source.text().len());
                let (line, column) = lines.byte_to_line_column(byte_offset).unwrap_or((0, 0));
                JumpResult {
                    found: true,
                    path: world
                        .path_for_id(id)
                        .map(|p| p.to_string_lossy().into_owned()),
                    untitled: id == untitled_id(),
                    offset_utf16: lines.byte_to_utf16(byte_offset).map(|o| o as u32),
                    line: Some(line as u32 + 1),
                    column: Some(column as u32 + 1),
                    ..Default::default()
                }
            }
            typst_ide::Jump::Url(url) => JumpResult {
                found: true,
                url: Some(url.to_string()),
                ..Default::default()
            },
            typst_ide::Jump::Position(pos) => JumpResult {
                found: true,
                position: Some(self.shown(DocPosition {
                    page: pos.page.get() - 1,
                    x: pos.point.x.to_pt(),
                    y: pos.point.y.to_pt(),
                    size: None,
                })),
                ..Default::default()
            },
        })
    }

    /// Where in the last compiled document the text at `offset_utf16` in
    /// `path` (or the untitled document) ended up. Empty when it isn't part of
    /// the document, or the cursor isn't on text.
    pub fn jump_from_cursor(
        &self,
        path: Option<&str>,
        offset_utf16: u32,
    ) -> Result<Vec<DocPosition>, String> {
        let (Some(world), Some(doc)) = (&self.world, &self.document) else {
            return Ok(vec![]);
        };
        let Some(id) = file_id(world, path.unwrap_or(UNTITLED_KEY)) else {
            return Ok(vec![]);
        };
        // The text this file had in the last compile, which the document's
        // positions refer to.
        let Ok(source) = world.source(id) else {
            return Ok(vec![]);
        };
        let Some(cursor) = source.lines().utf16_to_byte(offset_utf16 as usize) else {
            return Ok(vec![]);
        };
        let positions = cursor_positions(doc, &source, cursor);
        Ok(positions.into_iter().map(|pos| self.shown(pos)).collect())
    }

    /// Prepares an export of `entry`, or else of what was compiled last, to run
    /// on its own thread. PDF, SVG and PNG use the last compiled document if
    /// that's the one, and isn't fitted to a screen; HTML and bundles compile
    /// again, in a fork of the world.
    fn export(
        &mut self,
        entry: Option<&str>,
        request: export::Request,
    ) -> Result<Detached, String> {
        // Not with a ghost in it.
        if let (Some(_), Some(session)) = (&self.ghosted, self.session) {
            let (root, entry) = self.target.clone();
            let options = self.world.as_ref().map(|world| world.options().clone());
            let args = CompileArgs {
                session,
                root,
                entry,
                files: vec![],
                fit: None,
                options: options.unwrap_or_default(),
                text_only: false,
            };
            self.compile(args, None)?;
        }
        let mut world = self.world.as_ref().ok_or("nothing compiled yet")?.fork();
        let main = match entry {
            Some(path) => world
                .id_for_path(Path::new(path))
                .ok_or("that file is outside the project folder")?,
            None => world.main(),
        };
        let is_paged = !matches!(request.format.as_str(), "html" | "bundle");
        if let (true, Some(doc)) = (is_paged, &self.document) {
            if self.document_main == Some(main) && !self.is_fitted() {
                let doc = doc.clone();
                return Ok(Box::new(move || {
                    let result = export::paged(&doc, &request)
                        .map_err(|diags| export::format_diags(&world, &diags))?;
                    serde_json::to_string(&result).map_err(|e| e.to_string())
                }));
            }
        }
        Ok(Box::new(move || {
            world.set_main(main);
            world.reset();
            let result = match request.format.as_str() {
                "html" => typst::compile::<HtmlDocument>(&world)
                    .output
                    .and_then(|doc| export::html(&doc, &request)),
                "bundle" => typst::compile::<Bundle>(&world)
                    .output
                    .and_then(|bundle| export::bundle(&bundle, &request)),
                _ => typst::compile::<PagedDocument>(&world)
                    .output
                    .and_then(|doc| export::paged(&doc, &request)),
            };
            let result = result.map_err(|diags| export::format_diags(&world, &diags))?;
            serde_json::to_string(&result).map_err(|e| e.to_string())
        }))
    }
}

/// A page of a recent compile, all of it, for the page editor.
pub fn page_view(shared: &Shared, args: &str) -> Result<Vec<u8>, String> {
    #[derive(Deserialize)]
    struct Args {
        hash: String,
        #[serde(flatten)]
        shown: live::Shown,
    }
    #[derive(Serialize)]
    struct Header {
        version: u64,
        views: Vec<live::View>,
    }
    let args: Args = serde_json::from_str(args).map_err(|e| e.to_string())?;
    let (version, text) = shared.text.lock().clone();
    let page = shared.pages.lock().get(&args.hash);
    let page = page.ok_or("the page isn't from a recent compile")?;
    let mut answer = live::Answer::default();
    let view = live::view(
        &mut answer,
        &shared.fonts,
        &args.shown,
        &args.hash,
        &page,
        None,
        text.as_ref(),
    );
    answer.finish(&Header {
        version,
        views: vec![view],
    })
}

/// Compiles the document for a small screen. `None` when that can't be done.
fn compile_fitted(
    world: &mut EditorWorld,
    fit: Fit,
    body_text: &mut f64,
) -> Option<Warned<SourceResult<PagedDocument>>> {
    // How large its text is shows only once it's laid out. It's the same from then on.
    for _ in 0..2 {
        world.set_paper(Some(fit.paper(*body_text)));
        let warned = typst::compile::<PagedDocument>(&*world);
        let size = fit::body_text(warned.output.as_ref().ok()?);
        if (size - *body_text).abs() < 0.5 {
            return Some(warned);
        }
        *body_text = size;
    }
    world.set_paper(Some(fit.paper(*body_text)));
    let warned = typst::compile::<PagedDocument>(&*world);
    warned.output.is_ok().then_some(warned)
}

/// Where the character at byte `cursor` of `source` was laid out: everywhere, as
/// a heading is in the table of contents too, and a header on every page. Like
/// `typst_ide::jump_from_cursor`, but finds the glyph under the cursor rather
/// than where its whole run of text starts, which in a long paragraph can be
/// several lines earlier.
fn cursor_positions(doc: &PagedDocument, source: &Source, cursor: usize) -> Vec<DocPosition> {
    let is_text =
        |node: &LinkedNode| matches!(node.kind(), SyntaxKind::Text | SyntaxKind::MathText);
    let root = LinkedNode::new(source.root());
    let Some(node) = root
        .leaf_at(cursor, Side::Before)
        .filter(is_text)
        .or_else(|| root.leaf_at(cursor, Side::After).filter(is_text))
    else {
        return vec![];
    };
    let within = cursor.saturating_sub(node.offset());
    doc.pages()
        .iter()
        .enumerate()
        .flat_map(|(page, p)| {
            let mut found = Glyphs::default();
            find_glyphs(
                &p.frame,
                Transform::identity(),
                node.span(),
                within,
                &mut found,
            );
            found
                .places
                .into_iter()
                .map(move |(point, size)| DocPosition {
                    page,
                    x: point.x.to_pt(),
                    y: point.y.to_pt(),
                    size: Some(size.to_pt()),
                })
        })
        .collect()
}

/// The language most of the text is in, by about the first thousand characters in the
/// first pages: a title page alone may not say.
fn language_of<'a>(frames: impl Iterator<Item = &'a Frame>) -> Option<String> {
    let mut lengths = BTreeMap::new();
    for frame in frames.take(20) {
        count_languages(frame, &mut lengths);
        if lengths.values().sum::<usize>() > 1000 {
            break;
        }
    }
    let (language, _) = lengths.into_iter().max_by_key(|(_, length)| *length)?;
    Some(language)
}

/// Whether there's a `lang: "en"` in the text.
fn sets_english(text: &str) -> bool {
    text.match_indices("\"en\"").any(|(at, _)| {
        let before = text[..at].trim_end().strip_suffix(':');
        before.is_some_and(|before| before.trim_end().ends_with("lang"))
    })
}

fn count_languages(frame: &Frame, lengths: &mut BTreeMap<String, usize>) {
    for (_, item) in frame.items() {
        match item {
            FrameItem::Group(group) => count_languages(&group.frame, lengths),
            FrameItem::Text(text) => {
                let language = match &text.region {
                    Some(region) => format!("{}-{}", text.lang.as_str(), region.as_str()),
                    None => text.lang.as_str().into(),
                };
                *lengths.entry(language).or_default() += text.glyphs.len();
            }
            _ => {}
        }
    }
}

/// The glyphs for one place in the source, and their size.
#[derive(Default)]
struct Glyphs {
    offset: usize,
    places: Vec<(Point, Abs)>,
}

/// Finds the last glyph of `span` at or before offset `within` in it, each time
/// it's there.
fn find_glyphs(frame: &Frame, ts: Transform, span: Span, within: usize, found: &mut Glyphs) {
    for (pos, item) in frame.items() {
        match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                find_glyphs(&group.frame, ts, span, within, found);
            }
            FrameItem::Text(text) => {
                let mut x = pos.x;
                let mut best: Option<(usize, Abs)> = None;
                for glyph in &text.glyphs {
                    let offset = usize::from(glyph.span.1);
                    if glyph.span.0 == span
                        && offset <= within
                        && best.is_none_or(|(b, _)| offset >= b)
                    {
                        best = Some((offset, x));
                    }
                    x += glyph.x_advance.at(text.size);
                }
                let Some((offset, x)) = best.filter(|(b, _)| *b >= found.offset) else {
                    continue;
                };
                if offset > found.offset {
                    found.offset = offset;
                    found.places.clear();
                }
                let place = Point::new(x, pos.y).transform(ts);
                found.places.push((place, text.size));
            }
            _ => {}
        }
    }
}

fn file_id(world: &EditorWorld, key: &str) -> Option<FileId> {
    if key == UNTITLED_KEY {
        Some(untitled_id())
    } else {
        world.id_for_path(Path::new(key))
    }
}

/// Describes a diagnostic for the frontend. It points at the first place in
/// the user's own files: an error raised inside a package is reported where
/// the package was called.
fn diagnostic(world: &EditorWorld, d: &SourceDiagnostic) -> Diagnostic {
    let own = |span: &DiagSpan| {
        span.id()
            .is_some_and(|id| matches!(id.root(), VirtualRoot::Project))
    };
    let span = std::iter::once(d.span)
        .chain(d.trace.iter().map(|t| DiagSpan::from(t.span)))
        .find(|span| own(span))
        .unwrap_or(d.span);

    let mut out = Diagnostic {
        severity: match d.severity {
            Severity::Error => "error",
            Severity::Warning => "warning",
        },
        message: d.message.to_string(),
        hints: d.hints.iter().map(|h| h.v.to_string()).collect(),
        path: None,
        untitled: false,
        file: None,
        from: None,
        to: None,
        line: None,
        column: None,
    };
    let Some(id) = span.id() else {
        return out;
    };
    out.untitled = id == untitled_id();
    out.path = world
        .path_for_id(id)
        .map(|p| p.to_string_lossy().into_owned());
    out.file = Some(match id.root() {
        VirtualRoot::Package(spec) => format!("{spec}{}", id.vpath().get_with_slash()),
        VirtualRoot::Project if out.untitled => "untitled.typ".into(),
        VirtualRoot::Project => id.vpath().get_without_slash().to_string(),
    });
    if let Ok(source) = world.source(id) {
        if let Some(range) = world.range(span) {
            let lines = source.lines();
            out.from = lines.byte_to_utf16(range.start).map(|o| o as u32);
            out.to = lines.byte_to_utf16(range.end).map(|o| o as u32);
            if let Some((line, column)) = lines.byte_to_line_column(range.start) {
                out.line = Some(line as u32 + 1);
                out.column = Some(column as u32 + 1);
            }
        }
    }
    out
}

fn fast_hash<T: std::hash::Hash + ?Sized>(v: &T) -> u64 {
    use std::hash::Hasher;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    v.hash(&mut h);
    h.finish()
}

fn apply_patches(buf: &mut Vec<u16>, mut patches: Vec<Patch>) -> Result<(), String> {
    // Validate against the original length first so a bad patch can't leave
    // the buffer half-mutated.
    let len = buf.len();
    for p in &patches {
        if p.from > p.to || (p.to as usize) > len {
            return Err(format!(
                "patch out of range: from={} to={} len={len}",
                p.from, p.to
            ));
        }
    }
    // CodeMirror's changes refer to the original document and don't overlap;
    // applying them right to left keeps earlier positions valid.
    patches.sort_by_key(|p| std::cmp::Reverse(p.from));
    for p in patches {
        let insert: Vec<u16> = p.insert.encode_utf16().collect();
        buf.splice(p.from as usize..p.to as usize, insert);
    }
    Ok(())
}
