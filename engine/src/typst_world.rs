use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration as StdDuration, SystemTime};

use parking_lot::Mutex;
use serde::Deserialize;
use typst::diag::{EcoString, FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Dict, Duration, IntoValue};
use typst::syntax::package::PackageSpec;
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook, FontInfo};
use typst::utils::LazyHash;
use typst::{Feature, Features, Library, LibraryExt, World};

use typst_kit::datetime::Time;
use typst_kit::downloader::Downloader;
use typst_kit::files::{FileLoader, FileStore, FsRoot};
use typst_kit::fonts::{self, FontPath, FontSource, FontStore};
use typst_kit::packages::SystemPackages;

use crate::fit::{Fitted, Paper};

/// Shared, expensive-to-build state reused across compilations.
pub struct SharedAssets {
    /// The fonts every project can use, in the order they're looked up.
    base_fonts: Vec<(BaseFont, FontInfo)>,
    /// Those fonts, for the projects that bring none of their own.
    fonts: Arc<FontStore>,
    pub packages: SystemPackages,
    /// The library for projects that set no `sys.inputs`.
    library: Arc<LazyHash<Library>>,
}

/// A font of the machine or one Typst embeds, loaded when it's first used and
/// then shared by every store it's in.
#[derive(Clone)]
struct BaseFont(Arc<(Option<FontPath>, OnceLock<Option<Font>>)>);

impl FontSource for BaseFont {
    fn load(&self) -> Option<Font> {
        let (path, font) = &*self.0;
        font.get_or_init(|| path.as_ref()?.load()).clone()
    }
}

impl SharedAssets {
    /// `downloader` fetches packages from Typst Universe; `font_dirs` are
    /// searched for fonts besides the system's.
    pub fn new(downloader: impl Downloader, font_dirs: &[PathBuf]) -> Self {
        // System fonts first, so a font installed on the machine wins over the
        // copy of it Typst embeds (as the Typst CLI does).
        let system = font_dirs
            .iter()
            .flat_map(|dir| fonts::scan(dir))
            .chain(fonts::system())
            .map(|(path, info)| (BaseFont((Some(path), OnceLock::new()).into()), info));
        let embedded = fonts::embedded()
            .map(|(font, info)| (BaseFont((None, OnceLock::from(Some(font))).into()), info));
        let base_fonts: Vec<_> = system.chain(embedded).collect();
        let mut fonts = FontStore::new();
        fonts.extend(base_fonts.iter().cloned());

        Self {
            base_fonts,
            fonts: Arc::new(fonts),
            // The same package locations as the Typst CLI: packages installed
            // under the data directory, then the download cache, which
            // packages from Typst Universe are downloaded into.
            packages: SystemPackages::new(downloader),
            library: Arc::new(LazyHash::new(library(Dict::new()))),
        }
    }

    fn fonts_for(&self, options: &ProjectOptions) -> Arc<FontStore> {
        if options.fonts.is_empty() && options.font_folders.is_empty() {
            return self.fonts.clone();
        }
        // The project's own fonts win over the machine's, so it looks the same
        // on every machine.
        let mut store = FontStore::new();
        for file in &options.fonts {
            if let Ok(data) = std::fs::read(&file.path) {
                store.extend(Font::iter(Bytes::new(data)).map(|font| {
                    let info = font.info().clone();
                    (font, info)
                }));
            }
        }
        for folder in &options.font_folders {
            store.extend(fonts::scan(Path::new(folder)));
        }
        store.extend(self.base_fonts.iter().cloned());
        Arc::new(store)
    }

    fn library_for(&self, options: &ProjectOptions) -> Arc<LazyHash<Library>> {
        if options.inputs.is_empty() {
            return self.library.clone();
        }
        let inputs = options
            .inputs
            .iter()
            .map(|(key, value)| (key.as_str().into(), value.as_str().into_value()))
            .collect();
        Arc::new(LazyHash::new(library(inputs)))
    }
}

/// What a project asks for beyond its files.
#[derive(Deserialize, Debug, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectOptions {
    /// Values for `sys.inputs`, like the Typst CLI's `--input key=value`.
    pub inputs: BTreeMap<String, String>,
    /// Font files in the project.
    pub fonts: Vec<FontFile>,
    /// Folders to look for fonts in, like the Typst CLI's `--font-path`.
    pub font_folders: Vec<String>,
}

/// A font file, with when it was last modified, so a changed one loads again.
#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct FontFile {
    pub path: String,
    #[serde(default)]
    pub modified: u64,
}

/// The standard library, with every in-development feature Typst offers
/// enabled (HTML export, multi-file bundles, extra accessibility elements), so
/// documents can use everything the Typst CLI can with `--features`.
fn library(inputs: Dict) -> Library {
    let features: Features = [Feature::Html, Feature::Bundle, Feature::A11yExtras]
        .into_iter()
        .collect();
    Library::builder()
        .with_inputs(inputs)
        .with_features(features)
        .build()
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
    options: ProjectOptions,
    fonts: Arc<FontStore>,
    library: Arc<LazyHash<Library>>,
    /// Packages to suggest (see `IdeWorld::packages`).
    packages: Arc<Vec<Package>>,
    now: Time,
    /// Set while the document is laid out for a small screen.
    fitted: Option<Fitted>,
}

/// A package, with what it's for if that's known.
pub type Package = (PackageSpec, Option<EcoString>);

/// Loads a file from the editor's overlays, the project folder or a package.
struct Loader {
    /// The project folder as the frontend names it; paths sent back to the
    /// frontend are built from it so they match the ones it already has.
    root: PathBuf,
    overlays: HashMap<FileId, Arc<str>>,
    assets: Arc<SharedAssets>,
    /// Files read from disk for earlier compiles. Typst asks for every file
    /// again on each one, and a document's images are far bigger than its text:
    /// reading them anew, and hashing them to see that nothing changed, took
    /// longer than the rest of a keystroke's compile.
    disk: Mutex<HashMap<FileId, DiskFile>>,
}

#[derive(Clone)]
struct DiskFile {
    modified: SystemTime,
    len: u64,
    data: Bytes,
    /// How many compiles it has gone unused for.
    idle: u8,
}

/// Files unused for this many compiles are let go. Not right away: a compile
/// that stops at an error doesn't get to everything the next one needs.
const MAX_IDLE: u8 = 20;

/// A file changed more recently than this might change again without its time
/// showing it (some file systems only keep it to two seconds), so it's read
/// every time until then.
const SETTLED: StdDuration = StdDuration::from_secs(3);

/// The editor's text has a single character between lines, whatever the file
/// has, so positions only mean the same in both if the engine's has too.
fn with_line_feeds(data: Vec<u8>) -> Vec<u8> {
    if !data.contains(&b'\r') {
        return data;
    }
    let mut out = Vec::with_capacity(data.len());
    let mut bytes = data.into_iter().peekable();
    while let Some(byte) = bytes.next() {
        if byte == b'\r' {
            bytes.next_if_eq(&b'\n');
            out.push(b'\n');
        } else {
            out.push(byte);
        }
    }
    out
}

impl Loader {
    fn read(&self, id: FileId, path: &Path) -> FileResult<Bytes> {
        let error = |e| FileError::from_io(e, path);
        let meta = std::fs::metadata(path).map_err(error)?;
        if meta.is_dir() {
            return Err(FileError::IsDirectory);
        }
        let len = meta.len();
        let modified = meta.modified().ok();
        if let Some(file) = self.disk.lock().get_mut(&id) {
            if Some(file.modified) == modified && file.len == len {
                file.idle = 0;
                return Ok(file.data.clone());
            }
        }

        let mut data = std::fs::read(path).map_err(error)?;
        if matches!(id.root(), VirtualRoot::Project) && id.vpath().extension() == Some("typ") {
            data = with_line_feeds(data);
        }
        let data = Bytes::new(data);
        let settled = modified.filter(|m| m.elapsed().is_ok_and(|age| age > SETTLED));
        let mut disk = self.disk.lock();
        match settled {
            Some(modified) => {
                let data = data.clone();
                disk.insert(
                    id,
                    DiskFile {
                        modified,
                        len,
                        data,
                        idle: 0,
                    },
                );
            }
            None => {
                disk.remove(&id);
            }
        }
        Ok(data)
    }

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
        self.read(id, &self.fs_root(id)?.resolve(id.vpath())?)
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
        Self {
            main: untitled_id(),
            files: FileStore::new(Loader {
                root,
                overlays: HashMap::new(),
                assets: assets.clone(),
                disk: Mutex::default(),
            }),
            options: ProjectOptions::default(),
            fonts: assets.fonts.clone(),
            library: assets.library.clone(),
            packages: Arc::default(),
            assets,
            now: Time::system(),
            fitted: None,
        }
    }

    /// A copy that shares this world's files and assets, so it can compile on
    /// another thread (e.g. an HTML export) while this one keeps compiling the
    /// live preview. It has the document's own paper.
    pub fn fork(&self) -> Self {
        let loader = self.files.loader();
        Self {
            main: self.main,
            files: FileStore::new(Loader {
                root: loader.root.clone(),
                overlays: loader.overlays.clone(),
                assets: self.assets.clone(),
                disk: Mutex::new(loader.disk.lock().clone()),
            }),
            assets: self.assets.clone(),
            options: self.options.clone(),
            fonts: self.fonts.clone(),
            library: self.library.clone(),
            packages: self.packages.clone(),
            now: Time::system(),
            fitted: None,
        }
    }

    /// Applies the project's options, loading its fonts if they changed.
    pub fn set_options(&mut self, options: ProjectOptions) {
        if options == self.options {
            return;
        }
        if options.inputs != self.options.inputs {
            self.library = self.assets.library_for(&options);
            self.fitted = None; // it has a library of its own
        }
        if options.fonts != self.options.fonts || options.font_folders != self.options.font_folders
        {
            self.fonts = self.assets.fonts_for(&options);
        }
        self.options = options;
    }

    pub fn options(&self) -> &ProjectOptions {
        &self.options
    }

    pub fn set_packages(&mut self, packages: Arc<Vec<Package>>) {
        self.packages = packages;
    }

    pub(crate) fn root(&self) -> &Path {
        &self.files.loader().root
    }

    /// Lays the document out for `paper` instead of its own.
    pub fn set_paper(&mut self, paper: Option<Paper>) {
        if self.fitted.as_ref().map(|f| f.paper) != paper {
            let library = &self.library;
            self.fitted = paper.map(|paper| Fitted::new(paper, Library::clone(library)));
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

    /// Has files read again, for the overlays set since.
    pub fn text_changed(&mut self) {
        self.files.reset();
    }

    /// Reset per-compilation state, so the next compile sees current files.
    pub fn reset(&mut self) {
        self.text_changed();
        self.files.loader_mut().disk.get_mut().retain(|_, file| {
            file.idle += 1;
            file.idle <= MAX_IDLE
        });
        self.now.reset();
    }
}

impl typst_ide::IdeWorld for EditorWorld {
    fn upcast(&self) -> &dyn World {
        self
    }

    fn packages(&self) -> &[Package] {
        &self.packages
    }

    /// The project's files, to suggest paths from.
    fn files(&self) -> Vec<FileId> {
        crate::list_project_files(&self.root().to_string_lossy())
            .unwrap_or_default()
            .iter()
            .filter(|file| !file.is_dir)
            .filter_map(|file| self.id_for_path(Path::new(&file.path)))
            .collect()
    }
}

impl World for EditorWorld {
    fn library(&self) -> &LazyHash<Library> {
        match &self.fitted {
            Some(fitted) => &fitted.library,
            None => &self.library,
        }
    }

    fn book(&self) -> &LazyHash<FontBook> {
        self.fonts.book()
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
        self.fonts.font(index)
    }

    fn today(&self, offset: Option<Duration>) -> Option<Datetime> {
        self.now.today(offset)
    }
}
