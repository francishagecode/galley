//! The compile thread's state: the Typst world, the text of every file open
//! in the editor, and the last compiled document. Only the compile thread
//! touches it, so none of it needs a lock.

use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use typst::diag::{Severity, SourceDiagnostic, SourceResult, Warned};
use typst::introspection::PagedPosition;
use typst::layout::{Abs, Frame, FrameItem, Point, Transform};
use typst::syntax::{DiagSpan, FileId, LinkedNode, Side, Source, Span, SyntaxKind, VirtualRoot};
use typst::{World, WorldExt};
use typst_bundle::Bundle;
use typst_html::HtmlDocument;
use typst_layout::{Page, PagedDocument};

use crate::fit::{self, Fit};
use crate::typst_world::{untitled_id, EditorWorld, SharedAssets};
use crate::visual::{self, ImageOp, Target};
use crate::{export, fragments, live, warm, Shared};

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
    /// What was compiled last: the folder and the file.
    target: (Option<String>, Option<String>),
    /// The pieces a fitted document is shown in: the page each is from, and its top.
    slices: Vec<(usize, Abs)>,
    /// The size of the body text of the last fitted document.
    body_text: f64,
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
            target: (None, None),
            slices: Vec::new(),
            body_text: fit::USUAL_TEXT,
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
        struct ExportArgs {
            format: String,
            path: String,
            ppi: Option<f32>,
            #[serde(default)]
            pdf_standards: Vec<typst_pdf::PdfStandard>,
            pdf_tagged: Option<bool>,
            #[serde(default)]
            pretty: bool,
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
                let request = parse::<ExportArgs>(args).map(|a| export::Request {
                    format: a.format.to_lowercase(),
                    path: a.path,
                    ppi: a.ppi,
                    pdf_standards: a.pdf_standards,
                    pdf_tagged: a.pdf_tagged.unwrap_or(true),
                    pretty: a.pretty,
                });
                return match request.and_then(|r| self.export(r)) {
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
        let world = self.world.as_mut().expect("world was just set");
        if let Some(key) = self.ghosted.take() {
            if let (Some(id), Some(sync)) = (file_id(world, &key), self.files.get(&key)) {
                world.set_overlay(id, sync.text.clone());
            }
        }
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
        // What hasn't been of use for a while goes. Undoing something soon after
        // is still quick.
        comemo::evict(30);

        let sources = world
            .dependencies()
            .into_iter()
            .filter_map(|id| world.path_for_id(id))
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
                let mut store = HashMap::with_capacity(doc.pages().len());
                let mut show = |page: &Page| {
                    let hash = format!("{:032x}", typst::utils::hash128(page));
                    store.insert(hash.clone(), page.clone());
                    result.pages.push(PageData {
                        hash,
                        width_pt: page.frame.width().to_pt(),
                        height_pt: page.frame.height().to_pt(),
                    });
                };
                self.slices.clear();
                if is_fitted {
                    for slice in fit::slices(&doc) {
                        show(&slice.piece);
                        self.slices.push((slice.page, slice.top));
                    }
                } else {
                    doc.pages().iter().for_each(show);
                }
                self.shared.pages.lock().replace(store);
                pages_ms = t_pages.elapsed().as_millis() as u64;
                self.document = Some(Arc::new(doc));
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
        result.diagnostics = diagnostics;
        result.timing = CompileTiming {
            apply_ms,
            compile_ms,
            pages_ms,
            total_ms: t_total.elapsed().as_millis() as u64,
        };
        Ok(result)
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

    /// The world and document of the last successful compile, if it was for the
    /// document's own paper. A fitted one isn't there to be worked on.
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

    /// Prepares an export to run on its own thread. PDF, SVG and PNG use the
    /// last compiled document, unless that's fitted to a screen; HTML and
    /// bundles compile again, in a fork of the world.
    fn export(&mut self, request: export::Request) -> Result<Detached, String> {
        // Not with a ghost in it.
        if let (Some(_), Some(session)) = (&self.ghosted, self.session) {
            let (root, entry) = self.target.clone();
            let args = CompileArgs {
                session,
                root,
                entry,
                files: vec![],
                fit: None,
            };
            self.compile(args, None)?;
        }
        if matches!(request.format.as_str(), "html" | "bundle") {
            let world = self.world.as_ref().ok_or("nothing compiled yet")?.fork();
            return Ok(Box::new(move || {
                let mut world = world;
                world.reset();
                let result = if request.format == "html" {
                    let doc = typst::compile::<HtmlDocument>(&world)
                        .output
                        .map_err(|diags| export::format_diags(&world, &diags))?;
                    export::html(&doc, &request)
                } else {
                    let bundle = typst::compile::<Bundle>(&world)
                        .output
                        .map_err(|diags| export::format_diags(&world, &diags))?;
                    export::bundle(&bundle, &request)
                };
                let result = result.map_err(|diags| export::format_diags(&world, &diags))?;
                serde_json::to_string(&result).map_err(|e| e.to_string())
            }));
        }
        let world = self.world.as_ref().ok_or("nothing compiled yet")?.fork();
        let doc = self.document.clone().ok_or("nothing compiled yet")?;
        let doc = (!self.is_fitted()).then_some(doc);
        Ok(Box::new(move || {
            let doc = match doc {
                Some(doc) => doc,
                None => typst::compile::<PagedDocument>(&world)
                    .output
                    .map(Arc::new)
                    .map_err(|diags| export::format_diags(&world, &diags))?,
            };
            let result = export::paged(&doc, &request)
                .map_err(|diags| export::format_diags(&world, &diags))?;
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
