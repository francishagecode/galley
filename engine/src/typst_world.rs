use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use typst::diag::FileResult;
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Feature, Features, Library, LibraryExt, World};

use typst_kit::datetime::Time;
use typst_kit::downloader::Downloader;
use typst_kit::files::{FileLoader, FileStore, FsRoot};
use typst_kit::fonts::{self, FontStore};
use typst_kit::packages::SystemPackages;

use crate::fit::{Fitted, Paper};

/// Shared, expensive-to-build state reused across compilations.
pub struct SharedAssets {
    pub fonts: FontStore,
    pub packages: SystemPackages,
    pub library: LazyHash<Library>,
}

impl SharedAssets {
    /// `downloader` fetches packages from Typst Universe; `font_dirs` are
    /// searched for fonts besides the system's.
    pub fn new(downloader: impl Downloader, font_dirs: &[PathBuf]) -> Self {
        // System fonts first, so a font installed on the machine wins over the
        // copy of it Typst embeds (as the Typst CLI does).
        let mut fonts = FontStore::new();
        for dir in font_dirs {
            fonts.extend(fonts::scan(dir));
        }
        fonts.extend(fonts::system());
        fonts.extend(fonts::embedded());

        Self {
            fonts,
            // The same package locations as the Typst CLI: packages installed
            // under the data directory, then the download cache, which
            // packages from Typst Universe are downloaded into.
            packages: SystemPackages::new(downloader),
            library: LazyHash::new(library()),
        }
    }
}

/// The standard library, with every in-development feature Typst offers
/// enabled (HTML export, multi-file bundles, extra accessibility elements), so
/// documents can use everything the Typst CLI can with `--features`.
pub fn library() -> Library {
    let features: Features = [Feature::Html, Feature::Bundle, Feature::A11yExtras]
        .into_iter()
        .collect();
    Library::builder().with_features(features).build()
}

/// The file an untitled (never saved) document compiles as. One id for the
/// whole process, so its in-memory text can be looked up like any other file.
/// It's unique, so it never collides with a real `untitled.typ` in a project.
pub fn untitled_id() -> FileId {
    static ID: OnceLock<FileId> = OnceLock::new();
    *ID.get_or_init(|| {
        FileId::unique(RootedPath::new(
            VirtualRoot::Project,
            VirtualPath::new("untitled.typ").expect("a valid path"),
        ))
    })
}

/// A Typst world for one project folder. Files open in the editor are served
/// from memory (overlays), so unsaved edits in any of them reach the compile;
/// everything else is read from disk. The main file can change without
/// rebuilding the world, which keeps its caches warm.
pub struct EditorWorld {
    main: FileId,
    files: FileStore<Loader>,
    assets: Arc<SharedAssets>,
    now: Time,
    /// Set while the document is laid out for a small screen.
    fitted: Option<Fitted>,
}

/// Loads a file from the editor's overlays, the project folder or a package.
struct Loader {
    /// The project folder as the frontend names it; paths sent back to the
    /// frontend are built from it so they match the ones it already has.
    root: PathBuf,
    overlays: HashMap<FileId, Arc<str>>,
    assets: Arc<SharedAssets>,
}

impl Loader {
    fn fs_root(&self, id: FileId) -> FileResult<FsRoot> {
        Ok(match id.root() {
            VirtualRoot::Project => FsRoot::new(self.root.clone()),
            VirtualRoot::Package(spec) => self.assets.packages.obtain(spec)?,
        })
    }
}

impl FileLoader for Loader {
    fn load(&self, id: FileId) -> FileResult<Bytes> {
        if let Some(text) = self.overlays.get(&id) {
            return Ok(Bytes::from_string(text.clone()));
        }
        if id == untitled_id() {
            return Ok(Bytes::new([]));
        }
        self.fs_root(id)?.load(id.vpath())
    }
}

impl EditorWorld {
    /// A world for `root`, or for untitled documents when it's `None`.
    pub fn new(root: Option<PathBuf>, assets: Arc<SharedAssets>) -> Self {
        let root = root.unwrap_or_else(|| {
            let tmp = std::env::temp_dir().join("galley");
            let _ = std::fs::create_dir_all(&tmp);
            tmp
        });
        Self::with_overlays(root, HashMap::new(), assets)
    }

    fn with_overlays(
        root: PathBuf,
        overlays: HashMap<FileId, Arc<str>>,
        assets: Arc<SharedAssets>,
    ) -> Self {
        Self {
            main: untitled_id(),
            files: FileStore::new(Loader {
                root,
                overlays,
                assets: assets.clone(),
            }),
            assets,
            now: Time::system(),
            fitted: None,
        }
    }

    /// A copy that shares this world's files and assets but none of its
    /// caches, so it can compile on another thread (e.g. an HTML export) while
    /// this one keeps compiling the live preview. It has the document's own paper.
    pub fn fork(&self) -> Self {
        let loader = self.files.loader();
        let mut world = Self::with_overlays(
            loader.root.clone(),
            loader.overlays.clone(),
            self.assets.clone(),
        );
        world.main = self.main;
        world
    }

    pub(crate) fn root(&self) -> &Path {
        &self.files.loader().root
    }

    /// Lays the document out for `paper` instead of its own.
    pub fn set_paper(&mut self, paper: Option<Paper>) {
        if self.fitted.as_ref().map(|f| f.paper) != paper {
            self.fitted = paper.map(Fitted::new);
        }
    }

    pub fn set_main(&mut self, id: FileId) {
        self.main = id;
    }

    /// Serves `id` from `text` instead of disk.
    pub fn set_overlay(&mut self, id: FileId, text: Arc<str>) {
        self.files.loader_mut().overlays.insert(id, text);
    }

    pub fn clear_overlays(&mut self) {
        self.files.loader_mut().overlays.clear();
    }

    /// The id of a file under the project folder; `None` when it's outside.
    pub fn id_for_path(&self, path: &Path) -> Option<FileId> {
        let vpath = VirtualPath::virtualize(self.root(), path).ok()?;
        Some(RootedPath::new(VirtualRoot::Project, vpath).intern())
    }

    /// The path of a project file, as the frontend names it. `None` for
    /// package files and the untitled document.
    pub fn path_for_id(&self, id: FileId) -> Option<PathBuf> {
        if id == untitled_id() || !matches!(id.root(), VirtualRoot::Project) {
            return None;
        }
        id.vpath().realize(self.root()).ok()
    }

    /// Project files the last compile read: the main file, everything it
    /// imported or included, and the images and data files it loaded.
    pub fn dependencies(&mut self) -> Vec<FileId> {
        let (_, deps) = self.files.dependencies();
        deps.collect()
    }

    /// Reset per-compilation state, so the next compile sees current files.
    pub fn reset(&mut self) {
        self.files.reset();
        self.now.reset();
    }
}

impl typst_ide::IdeWorld for EditorWorld {
    fn upcast(&self) -> &dyn World {
        self
    }
}

impl World for EditorWorld {
    fn library(&self) -> &LazyHash<Library> {
        match &self.fitted {
            Some(fitted) => &fitted.library,
            None => &self.assets.library,
        }
    }

    fn book(&self) -> &LazyHash<FontBook> {
        self.assets.fonts.book()
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        let source = self.files.source(id)?;
        Ok(match &self.fitted {
            Some(fitted) => fitted.source(source),
            None => source,
        })
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        self.files.file(id)
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.assets.fonts.font(index)
    }

    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        self.now.today(offset)
    }
}
