//! What the editor asks while writing: what could go at the cursor, what the
//! thing under the pointer is, where it's defined, and what the document is
//! made of. Offsets are UTF-16, as in the rest of the API.

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;
use typst::foundations::{NativeElement, PathOrStr, Scope, Selector, StyleChain, Value};
use typst::introspection::Introspector;
use typst::model::HeadingElem;
use typst::syntax::ast::AstNode;
use typst::syntax::package::PackageSpec;
use typst::syntax::{
    ast, is_ident, FileId, LinkedNode, Side, Source, SyntaxKind, SyntaxNode, VirtualRoot,
};
use typst::{Library, LibraryExt, World, WorldExt};
use typst_ide::{CompletionKind, Definition, Tooltip};
use typst_layout::PagedDocument;

use crate::typst_world::{untitled_id, EditorWorld, Package, SharedAssets};

#[derive(Serialize, Default)]
pub struct Completions {
    /// Where the text they replace starts.
    from: u32,
    options: Vec<Completion>,
}

#[derive(Serialize)]
struct Completion {
    /// syntax, func, type, param, constant, path, package, label, font or symbol.
    kind: &'static str,
    label: String,
    /// What to insert when it's not the label, with `${placeholders}`.
    apply: Option<String>,
    detail: Option<String>,
    /// The character a symbol stands for.
    symbol: Option<String>,
}

/// What could go at `offset` of `source`. `explicit` when it was asked for
/// rather than offered while typing, which gives more.
pub fn complete(
    world: &EditorWorld,
    doc: Option<&PagedDocument>,
    source: &Source,
    offset: u32,
    explicit: bool,
) -> Completions {
    let lines = source.lines();
    let Some(cursor) = lines.utf16_to_byte(offset as usize) else {
        return Completions::default();
    };
    let continued = continue_keyword(source, cursor);
    let source = continued.as_ref().unwrap_or(source);
    let Some((from, options)) = typst_ide::autocomplete(world, doc, source, cursor, explicit)
    else {
        return Completions::default();
    };
    Completions {
        from: lines.byte_to_utf16(from).map_or(offset, |o| o as u32),
        options: options
            .into_iter()
            .map(|c| {
                let mut symbol = None;
                let kind = match c.kind {
                    CompletionKind::Syntax => "syntax",
                    CompletionKind::Func => "func",
                    CompletionKind::Type => "type",
                    CompletionKind::Param => "param",
                    CompletionKind::Constant => "constant",
                    CompletionKind::Path => "path",
                    CompletionKind::Package => "package",
                    CompletionKind::Label => "label",
                    CompletionKind::Font => "font",
                    CompletionKind::Symbol(s) => {
                        symbol = Some(s.to_string());
                        "symbol"
                    }
                };
                Completion {
                    kind,
                    label: c.label.to_string(),
                    apply: c.apply.map(|s| s.to_string()),
                    detail: c.detail.map(|s| s.to_string()),
                    symbol,
                }
            })
            .collect(),
    }
}

/// A name can be a keyword until it's typed in full: "not" on the way to "note".
/// Nothing completes a keyword, so this gives the text with one more letter.
fn continue_keyword(source: &Source, cursor: usize) -> Option<Source> {
    let root = LinkedNode::new(source.root());
    let leaf = root.leaf_at(cursor, Side::Before)?;
    // One that can't be where it is ("#not") is an error to the parser.
    let word = leaf.kind().is_keyword() || leaf.kind() == SyntaxKind::Error;
    if !word || !is_ident(leaf.leaf_text()) || leaf.range().end != cursor {
        return None;
    }
    let mut source = source.clone();
    source.edit(cursor..cursor, "x");
    Some(source)
}

#[derive(Serialize)]
pub struct Hover {
    text: String,
    /// Whether `text` is Typst code (a value) rather than prose.
    code: bool,
    /// The piece of syntax it's about.
    from: u32,
    to: u32,
}

/// What the thing at `offset` of `source` is: a function's description, a
/// variable's value, the text a label is on.
pub fn hover(
    world: &EditorWorld,
    doc: Option<&PagedDocument>,
    source: &Source,
    offset: u32,
) -> Option<Hover> {
    let lines = source.lines();
    let cursor = lines.utf16_to_byte(offset as usize)?;
    let (text, code) = match typst_ide::tooltip(world, doc, source, cursor, Side::After)? {
        Tooltip::Text(text) => (text, false),
        Tooltip::Code(code) => (code, true),
    };
    let root = LinkedNode::new(source.root());
    let range = root.leaf_at(cursor, Side::After)?.range();
    Some(Hover {
        text: text.to_string(),
        code,
        from: lines.byte_to_utf16(range.start)? as u32,
        to: lines.byte_to_utf16(range.end)? as u32,
    })
}

/// A place in the project's text.
#[derive(Serialize)]
pub struct Place {
    /// `None` with `untitled` for the untitled document.
    path: Option<String>,
    untitled: bool,
    offset: u32,
}

pub fn place(world: &EditorWorld, id: FileId, byte: usize) -> Option<Place> {
    let source = world.source(id).ok()?;
    Some(Place {
        path: world
            .path_for_id(id)
            .map(|p| p.to_string_lossy().into_owned()),
        untitled: id == untitled_id(),
        offset: source.lines().byte_to_utf16(byte)? as u32,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase", tag = "kind")]
pub enum FoundDefinition {
    /// In the project's own files.
    Place(Place),
    /// In a package, named as it's imported.
    Package { name: String },
    /// Part of Typst.
    Builtin,
}

/// Where the thing at `offset` of `source` is defined.
pub fn definition(
    world: &EditorWorld,
    doc: Option<&PagedDocument>,
    source: &Source,
    offset: u32,
) -> Option<FoundDefinition> {
    let cursor = source.lines().utf16_to_byte(offset as usize)?;
    // The side of the cursor the name is on isn't known.
    let found = typst_ide::definition(world, doc, source, cursor, Side::After)
        .or_else(|| typst_ide::definition(world, doc, source, cursor, Side::Before))?;
    let (id, byte) = match found {
        Definition::Std(_) => return Some(FoundDefinition::Builtin),
        Definition::File(id) => (id, 0),
        Definition::Span(span) => (span.id()?, world.range(span)?.start),
    };
    if let VirtualRoot::Package(spec) = id.root() {
        return Some(FoundDefinition::Package {
            name: spec.to_string(),
        });
    }
    place(world, id, byte).map(FoundDefinition::Place)
}

#[derive(Serialize)]
pub struct Heading {
    level: usize,
    /// As numbered in the document, if it is ("2.1").
    number: Option<String>,
    text: String,
    /// 0-based page index.
    page: Option<usize>,
    /// Where it's written, if that's in the project.
    place: Option<Place>,
}

/// The headings of the whole document, in order.
pub fn outline(world: &EditorWorld, doc: &PagedDocument) -> Vec<Heading> {
    let introspector = doc.introspector();
    introspector
        .query(&Selector::Elem(HeadingElem::ELEM, None))
        .iter()
        .filter_map(|content| {
            let heading = content.to_packed::<HeadingElem>()?;
            let page = content.location().and_then(|at| introspector.page(at));
            let span = content.span();
            Some(Heading {
                level: heading.resolve_level(StyleChain::default()).get(),
                number: heading
                    .numbers
                    .as_ref()
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty()),
                text: heading.body.plain_text().trim().to_string(),
                page: page.map(|n| n.get() - 1),
                place: span
                    .id()
                    .filter(|id| matches!(id.root(), VirtualRoot::Project))
                    .and_then(|id| place(world, id, world.range(span)?.start)),
            })
        })
        .collect()
}

#[derive(Serialize, Default, Clone, Copy, PartialEq, Debug)]
pub struct Count {
    pub words: usize,
    /// Letters, digits and punctuation, without spaces.
    pub characters: usize,
}

impl std::ops::AddAssign for Count {
    fn add_assign(&mut self, other: Self) {
        self.words += other.words;
        self.characters += other.characters;
    }
}

/// Counts the words written in `root` between the bytes of `range`: the prose,
/// not the code, math or raw text around it.
pub fn count_words(root: &SyntaxNode, range: std::ops::Range<usize>) -> Count {
    let mut text = String::new();
    prose(root, 0, &range, &mut text);
    count(&text)
}

fn count(text: &str) -> Count {
    Count {
        words: text
            .split_whitespace()
            .filter(|word| word.chars().any(char::is_alphanumeric))
            .count(),
        characters: text.chars().filter(|c| !c.is_whitespace()).count(),
    }
}

fn prose(node: &SyntaxNode, at: usize, range: &std::ops::Range<usize>, out: &mut String) {
    let end = at + node.len();
    if end <= range.start || at >= range.end {
        return;
    }
    match node.kind() {
        SyntaxKind::Text | SyntaxKind::SmartQuote | SyntaxKind::Link => {
            let text = node.leaf_text();
            let from = range.start.saturating_sub(at);
            let to = (range.end - at).min(text.len());
            // A selection's ends are whole characters, but better no text than a crash.
            out.push_str(text.get(from..to).unwrap_or_default());
        }
        // "\#", "~" (a space) and "--" stand for something that isn't a word.
        SyntaxKind::Escape => out.push_str(node.leaf_text().trim_start_matches('\\')),
        SyntaxKind::Shorthand if node.leaf_text() == "-?" => {} // a soft hyphen
        SyntaxKind::Equation | SyntaxKind::Raw => out.push(' '),
        // The markers around text join what's inside to what's next to it: "*b*old".
        SyntaxKind::Star | SyntaxKind::Underscore => {}
        _ if node.children().len() == 0 => out.push(' '),
        _ => {
            let mut at = at;
            for child in node.children() {
                prose(child, at, range, out);
                at += child.len();
            }
        }
    }
}

/// What's written between a heading and the next one, whatever its level.
#[derive(Serialize)]
pub struct Section {
    /// 0 for what's before the first heading.
    level: usize,
    /// The heading as it's written, without its "=".
    heading: String,
    place: Option<Place>,
    #[serde(flatten)]
    count: Count,
}

/// The document's sections with how much is in them, in order, going into the
/// files it includes.
pub fn sections(world: &EditorWorld) -> Vec<Section> {
    let mut walk = Sections {
        world,
        open: vec![],
        found: vec![Section {
            level: 0,
            heading: String::new(),
            place: None,
            count: Count::default(),
        }],
        text: String::new(),
    };
    walk.file(world.main());
    walk.close();
    walk.found
}

struct Sections<'a> {
    world: &'a EditorWorld,
    /// The files that are being read, which include each other.
    open: Vec<FileId>,
    found: Vec<Section>,
    /// What's in the last section so far.
    text: String,
}

impl Sections<'_> {
    fn file(&mut self, id: FileId) {
        if self.open.contains(&id) || matches!(id.root(), VirtualRoot::Package(_)) {
            return;
        }
        if let Ok(source) = self.world.source(id) {
            self.open.push(id);
            self.node(&LinkedNode::new(source.root()), id);
            self.open.pop();
            self.text.push(' ');
        }
    }

    fn close(&mut self) {
        if let Some(section) = self.found.last_mut() {
            section.count = count(&std::mem::take(&mut self.text));
        }
    }

    fn node(&mut self, node: &LinkedNode, id: FileId) {
        match node.kind() {
            SyntaxKind::Heading => {
                self.close();
                let heading = node.cast::<ast::Heading>();
                self.found.push(Section {
                    level: heading.map_or(1, |heading| heading.depth().get()),
                    heading: heading.map_or(String::new(), |heading| {
                        heading.body().to_untyped().full_text().to_string()
                    }),
                    place: place(self.world, id, node.offset()),
                    count: Count::default(),
                });
                prose(node, 0, &(0..node.len()), &mut self.text);
                self.text.push(' ');
            }
            SyntaxKind::ModuleInclude => {
                let source = node.cast::<ast::ModuleInclude>().map(|it| it.source());
                if let Some(ast::Expr::Str(path)) = source {
                    let path = PathOrStr::Str(path.get().as_str().into());
                    if let Ok(path) = path.resolve(id) {
                        self.file(path.intern());
                    }
                }
            }
            SyntaxKind::Equation | SyntaxKind::Raw => self.text.push(' '),
            _ if node.children().len() == 0 => prose(node, 0, &(0..node.len()), &mut self.text),
            _ => node.children().for_each(|child| self.node(&child, id)),
        }
    }
}

/// A character with a name in Typst's `sym` or `emoji`.
#[derive(Serialize)]
pub struct NamedSymbol {
    /// Without the module: "arrow.r.long".
    name: String,
    symbol: String,
    emoji: bool,
}

/// All of them that aren't deprecated, with every variant.
pub fn symbols() -> Vec<NamedSymbol> {
    fn collect(scope: &Scope, prefix: &str, emoji: bool, out: &mut Vec<NamedSymbol>) {
        for (name, binding) in scope.iter() {
            if binding.deprecation().is_some() {
                continue;
            }
            match binding.read() {
                Value::Module(module) => {
                    collect(module.scope(), &format!("{prefix}{name}."), emoji, out)
                }
                Value::Symbol(symbol) => {
                    for (modifiers, value, deprecation) in symbol.variants() {
                        if deprecation.is_some() {
                            continue;
                        }
                        let dot = if modifiers.is_empty() { "" } else { "." };
                        out.push(NamedSymbol {
                            name: format!("{prefix}{name}{dot}{}", modifiers.as_str()),
                            symbol: value.into(),
                            emoji,
                        });
                    }
                }
                _ => {}
            }
        }
    }
    let library = Library::default();
    let mut out = vec![];
    for (module, emoji) in [("sym", false), ("emoji", true)] {
        if let Some(Value::Module(module)) = library.global.scope().get(module).map(|b| b.read()) {
            collect(module.scope(), "", emoji, &mut out);
        }
    }
    out
}

/// Packages to suggest: those in `index`, Typst Universe's list of all of them,
/// and the ones installed or downloaded before.
pub fn packages(assets: &SharedAssets, index: &[Package]) -> Vec<Package> {
    let mut all = index.to_vec();
    let mut seen: HashSet<PackageSpec> = index.iter().map(|(spec, _)| spec.clone()).collect();
    for folder in [assets.packages.data(), assets.packages.cache()]
        .into_iter()
        .flatten()
    {
        for spec in installed(folder.path()) {
            if seen.insert(spec.clone()) {
                all.push((spec, None));
            }
        }
    }
    all
}

/// The packages in `folder`, which holds them as namespace/name/version.
fn installed(folder: &Path) -> Vec<PackageSpec> {
    let names = |dir: &Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect()
    };
    let mut out = Vec::new();
    for namespace in names(folder) {
        let dir = folder.join(&namespace);
        for name in names(&dir) {
            for version in names(&dir.join(&name)) {
                // Anything else in there doesn't parse as one.
                out.extend(format!("@{namespace}/{name}:{version}").parse::<PackageSpec>());
            }
        }
    }
    out
}

/// Reads Typst Universe's package index: a list of every version of every
/// package, with descriptions.
pub fn parse_index(json: &str) -> Result<Vec<Package>, String> {
    #[derive(serde::Deserialize)]
    struct Entry {
        name: String,
        version: String,
        description: Option<String>,
    }
    let entries: Vec<Entry> = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(entries
        .into_iter()
        .filter_map(|e| {
            let spec = format!("@preview/{}:{}", e.name, e.version).parse().ok()?;
            Some((spec, e.description.map(Into::into)))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(text: &str) -> usize {
        count_words(&typst::syntax::parse(text), 0..text.len()).words
    }

    #[test]
    fn counts_prose_and_nothing_else() {
        assert_eq!(count("One two three."), 3);
        assert_eq!(count("= A heading\n\n- an item\n+ another one\n"), 6);
        assert_eq!(count("It's a *b*old don't -- well."), 5);
        assert_eq!(count("#set text(font: \"Some Font\")\nText"), 1);
        assert_eq!(
            count("#let x = 5\n// a comment\nA $x + y$ B `raw text` C"),
            3
        );
        assert_eq!(
            count("#figure(caption: [A caption here], image(\"a.png\"))"),
            3
        );
        assert_eq!(count("non~breaking and C\\#"), 4);
    }

    #[test]
    fn counts_part_of_a_text() {
        let text = "alpha beta gamma delta";
        let root = typst::syntax::parse(text);
        assert_eq!(count_words(&root, 6..16).words, 2);
        assert_eq!(count_words(&root, 6..16).characters, 9);
        assert_eq!(count_words(&root, 3..3), Count::default());
    }

    #[test]
    fn reads_the_package_index() {
        let json = r#"[{"name":"cetz","version":"0.4.2","description":"Drawing","extra":1},
                       {"name":"bad name","version":"x"}]"#;
        let packages = parse_index(json).unwrap();
        assert_eq!(packages.len(), 1);
        assert_eq!(packages[0].0.to_string(), "@preview/cetz:0.4.2");
    }
}
