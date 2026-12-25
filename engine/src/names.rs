//! Everywhere a label or a name is written, to list them or to rename it.
//!
//! Names (variables, functions, their parameters, modules) are looked up the way
//! Typst does, following imports, but in the text alone. So it also works in
//! files no document uses yet and while there's an error somewhere, and a rename
//! can be checked before it's made: afterwards, every name has to mean what it
//! did before.

use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;

use serde::Serialize;
use typst::diag::EcoString;
use typst::foundations::{PathOrStr, Value};
use typst::syntax::ast::AstNode;
use typst::syntax::{
    ast, is_ident, is_valid_label_literal_id, FileId, LinkedNode, Side, Source, Span, SyntaxKind,
    SyntaxNode,
};
use typst::World;

use crate::typst_world::EditorWorld;

/// Names that lead to names that lead to names: far more than anyone writes, and
/// an end to files that import each other.
const MAX_DEPTH: usize = 40;

/// After everything in a file, where the names it exports are visible.
const END: usize = usize::MAX - 1;

/* ---------- What names are bound to ---------- */

/// A name, and what it stands for in part of a file.
struct Binding {
    /// `None` for everything in a module: `import "a.typ": *`.
    name: Option<EcoString>,
    visible: Range<usize>,
    /// Where the name is given. Missing when it's given elsewhere: in the file
    /// it's imported from, or by that file's name.
    at: Option<Range<usize>>,
    is: Is,
}

enum Is {
    Value {
        /// A function's parameters, among the file's bindings.
        params: Vec<usize>,
        /// What it's another name for: `let a = b.c`, `let a = b.with(..)`.
        alias: Option<Path>,
    },
    Module(Origin),
    /// Something from a module.
    Item(Origin, Vec<EcoString>),
}

/// Names with dots between them, and where they're read from.
#[derive(Clone)]
struct Path {
    names: Vec<EcoString>,
    pos: usize,
}

/// Where imported names come from.
#[derive(Clone)]
enum Origin {
    File(FileId),
    /// A module that has a name already.
    Named(Path, Span),
    /// A package, or a path that's worked out: only running it tells.
    Run(Span),
}

/// What a name stands for.
#[derive(Clone, PartialEq)]
enum Meaning {
    Binding(FileId, usize),
    /// Something that isn't in the project's text, e.g. in a package.
    Elsewhere,
}

struct Index {
    source: Source,
    bindings: Vec<Binding>,
}

/// The names in the project's files, read as they're needed.
struct Names<'a> {
    world: &'a EditorWorld,
    /// Text to use in place of what's in the world.
    changed: HashMap<FileId, Source>,
    files: RefCell<HashMap<FileId, Option<Rc<Index>>>>,
    /// What files export, as far as that was looked up.
    exports: RefCell<HashMap<(FileId, EcoString), Option<Meaning>>>,
}

impl<'a> Names<'a> {
    fn new(world: &'a EditorWorld, changed: HashMap<FileId, Source>) -> Self {
        Self {
            world,
            changed,
            files: RefCell::default(),
            exports: RefCell::default(),
        }
    }

    fn index(&self, file: FileId) -> Option<Rc<Index>> {
        if let Some(known) = self.files.borrow().get(&file) {
            return known.clone();
        }
        let source = match self.changed.get(&file) {
            Some(source) => Some(source.clone()),
            None => self.world.source(file).ok(),
        };
        let index = source.map(|source| {
            let mut bindings = vec![];
            collect(
                &LinkedNode::new(source.root()),
                file,
                usize::MAX,
                &mut bindings,
            );
            Rc::new(Index { source, bindings })
        });
        self.files.borrow_mut().insert(file, index.clone());
        index
    }

    /// Which of the bindings of `file` gives `name` its meaning at `pos`; and that
    /// meaning too, if it's one of everything in a module.
    fn bound(
        &self,
        file: FileId,
        name: &str,
        pos: usize,
        depth: usize,
    ) -> Option<(usize, Option<Meaning>)> {
        let index = self.index(file)?;
        let mut found: Vec<_> = index
            .bindings
            .iter()
            .enumerate()
            .filter(|(_, b)| b.visible.contains(&pos) && b.name.as_ref().is_none_or(|n| n == name))
            .collect();
        // The last one before it hides the others.
        found.sort_by_key(|(i, b)| Reverse((b.visible.start, *i)));
        found
            .into_iter()
            .find_map(|(i, binding)| match (&binding.name, &binding.is) {
                (None, Is::Module(origin)) => {
                    let meaning = self.exported(file, origin, name, depth + 1)?;
                    Some((i, Some(meaning)))
                }
                _ => Some((i, None)),
            })
    }

    /// What `name` stands for at `pos` of `file`; `None` if it's part of Typst,
    /// or nothing at all.
    fn lookup(&self, file: FileId, name: &str, pos: usize, depth: usize) -> Option<Meaning> {
        if depth > MAX_DEPTH {
            return None;
        }
        let (i, meaning) = self.bound(file, name, pos, depth)?;
        if meaning.is_some() {
            return meaning;
        }
        let index = self.index(file)?;
        let binding = &index.bindings[i];
        match &binding.is {
            Is::Item(origin, path) if binding.at.is_none() => {
                let item = self.item(file, origin, path, depth + 1);
                Some(item.unwrap_or(Meaning::Elsewhere))
            }
            _ => Some(Meaning::Binding(file, i)),
        }
    }

    /// What `name` stands for in the module that's imported from `origin` in `file`.
    fn exported(&self, file: FileId, origin: &Origin, name: &str, depth: usize) -> Option<Meaning> {
        let span = match origin {
            Origin::File(id) => {
                let key = (*id, EcoString::from(name));
                if let Some(known) = self.exports.borrow().get(&key) {
                    return known.clone();
                }
                // Nothing, for files that import each other until it's known.
                self.exports.borrow_mut().insert(key.clone(), None);
                let found = self.lookup(*id, name, END, depth + 1);
                self.exports.borrow_mut().insert(key, found.clone());
                return found;
            }
            Origin::Named(path, span) => {
                let module = self.path(file, path, depth + 1);
                if let Some((file, origin)) = module.and_then(|m| self.module(&m, depth + 1)) {
                    return self.exported(file, &origin, name, depth + 1);
                }
                *span
            }
            Origin::Run(span) => *span,
        };
        let index = self.index(file)?;
        let root = LinkedNode::new(index.source.root());
        let value = typst_ide::analyze_import(self.world, &root.find(span)?)?;
        value.scope()?.get(name).map(|_| Meaning::Elsewhere)
    }

    fn item(
        &self,
        file: FileId,
        origin: &Origin,
        path: &[EcoString],
        depth: usize,
    ) -> Option<Meaning> {
        let (first, rest) = path.split_first()?;
        let found = self.exported(file, origin, first, depth + 1)?;
        self.members(found, rest, depth + 1)
    }

    fn path(&self, file: FileId, path: &Path, depth: usize) -> Option<Meaning> {
        let (first, rest) = path.names.split_first()?;
        let found = self.lookup(file, first, path.pos, depth + 1)?;
        self.members(found, rest, depth + 1)
    }

    fn members(&self, of: Meaning, path: &[EcoString], depth: usize) -> Option<Meaning> {
        path.iter().try_fold(of, |meaning, name| {
            if meaning == Meaning::Elsewhere {
                return Some(meaning);
            }
            let (file, origin) = self.module(&meaning, depth + 1)?;
            self.exported(file, &origin, name, depth + 1)
        })
    }

    /// Where the module `meaning` stands for comes from, and the file that says so.
    fn module(&self, meaning: &Meaning, depth: usize) -> Option<(FileId, Origin)> {
        self.follow(
            meaning,
            depth,
            &|file, index, i| match &index.bindings[i].is {
                Is::Module(origin) => Some((file, origin.clone())),
                _ => None,
            },
        )
    }

    /// The parameter `name` of the function `meaning` stands for.
    fn param(&self, meaning: &Meaning, name: &str, depth: usize) -> Option<Meaning> {
        self.follow(meaning, depth, &|file, index, i| {
            let Is::Value { params, .. } = &index.bindings[i].is else {
                return None;
            };
            let named = |p: &&usize| index.bindings[**p].name.as_deref() == Some(name);
            Some(Meaning::Binding(file, *params.iter().find(named)?))
        })
    }

    /// The first thing `get` knows about what `meaning` stands for, or what that
    /// is another name for, and so on.
    fn follow<T>(
        &self,
        meaning: &Meaning,
        depth: usize,
        get: &dyn Fn(FileId, &Index, usize) -> Option<T>,
    ) -> Option<T> {
        let Meaning::Binding(file, i) = *meaning else {
            return None;
        };
        if depth > MAX_DEPTH {
            return None;
        }
        let index = self.index(file)?;
        if let Some(found) = get(file, &index, i) {
            return Some(found);
        }
        let next = match &index.bindings[i].is {
            Is::Value { alias, .. } => self.path(file, alias.as_ref()?, depth + 1)?,
            Is::Item(origin, path) => self.item(file, origin, path, depth + 1)?,
            Is::Module(_) => return None,
        };
        self.follow(&next, depth + 1, get)
    }

    /// What the name `leaf` of `file` stands for there.
    fn meaning(&self, file: FileId, leaf: &LinkedNode) -> Option<Meaning> {
        let name = leaf.leaf_text();
        match role(leaf)? {
            Role::Use => self.lookup(file, name, leaf.offset(), 0),
            Role::Given => {
                let index = self.index(file)?;
                let range = leaf.range();
                let mut bindings = index.bindings.iter();
                let i = bindings.position(|b| b.at.as_ref() == Some(&range))?;
                Some(Meaning::Binding(file, i))
            }
            Role::Argument(call) => self.argument(file, &call, name),
            Role::Member(access) => {
                let names = path_of(access.children().next()?.get())?;
                let pos = access.offset();
                let module = self.path(file, &Path { names, pos }, 0)?;
                self.members(module, std::slice::from_ref(name), 0)
            }
            Role::Item(item) => {
                let mut import = item.clone();
                while import.kind() != SyntaxKind::ModuleImport {
                    import = import.parent()?.clone();
                }
                let origin = origin(&import, file)?;
                let path: Vec<_> = item
                    .children()
                    .filter(|c| c.kind() == SyntaxKind::Ident && c.offset() <= leaf.offset())
                    .map(|c| c.leaf_text().clone())
                    .collect();
                let found = self.item(file, &origin, &path, 0);
                Some(found.unwrap_or(Meaning::Elsewhere))
            }
        }
    }

    /// The parameter that `call` gives something to with `name: ..`.
    fn argument(&self, file: FileId, call: &LinkedNode, name: &str) -> Option<Meaning> {
        let mut names = path_of(call.children().next()?.get())?;
        let pos = call.offset();
        if names.len() > 1 && names.last().is_some_and(|n| n == "with") {
            names.pop();
        }
        let function = self.path(file, &Path { names, pos }, 0)?;
        self.param(&function, name, 0)
    }

    /// Every place in `file` where `name` is used as a name, and what for.
    fn uses(&self, file: FileId, name: &str) -> Vec<(Range<usize>, Option<Meaning>)> {
        let Some(index) = self.index(file) else {
            return vec![];
        };
        let mut found = vec![];
        if index.source.text().contains(name) {
            leaves(&LinkedNode::new(index.source.root()), &mut |leaf| {
                if is_name(leaf.kind()) && leaf.leaf_text() == name {
                    found.push((leaf.range(), self.meaning(file, leaf)));
                }
            });
        }
        found
    }

    /// Where the name behind `meaning` is given.
    fn given_at(&self, meaning: &Meaning) -> Option<(FileId, Range<usize>)> {
        let Meaning::Binding(file, i) = *meaning else {
            return None;
        };
        let at = self.index(file)?.bindings[i].at.clone()?;
        Some((file, at))
    }

    /// Something to compare meanings in different versions of the text by; `map`
    /// says where a place is in the other version.
    fn identity(
        &self,
        meaning: &Option<Meaning>,
        map: impl Fn(FileId, usize) -> usize,
    ) -> (u8, Option<(String, usize)>) {
        match meaning {
            None => (0, None),
            Some(Meaning::Elsewhere) => (1, None),
            Some(Meaning::Binding(file, i)) => {
                let binding = self.index(*file).map(|index| {
                    let b = &index.bindings[*i];
                    b.at.as_ref().map_or(b.visible.start, |at| at.start)
                });
                (2, binding.map(|at| (format!("{file:?}"), map(*file, at))))
            }
        }
    }
}

/// What a name does in the text, going by what it's part of.
enum Role<'a> {
    /// It stands for whatever is bound to it there.
    Use,
    /// It's given here: to a variable, a function, a parameter or a module.
    Given,
    /// It says which parameter of a call something is for.
    Argument(LinkedNode<'a>),
    /// It comes after a dot, in this field access.
    Member(LinkedNode<'a>),
    /// It's what an import takes from a module.
    Item(LinkedNode<'a>),
}

/// `None` for the key of a dictionary.
fn role<'a>(leaf: &LinkedNode<'a>) -> Option<Role<'a>> {
    let mut node = leaf.clone();
    loop {
        let parent = node.parent()?.clone();
        // Whether the name comes after `token`, e.g. what follows `as`.
        let after = |token: SyntaxKind| {
            let mut before = parent.children().take_while(|c| c.offset() < node.offset());
            before.any(|c| c.kind() == token)
        };
        let is_first = parent.offset() == node.offset();
        let outer = parent.parent_kind();
        match parent.kind() {
            // Perhaps part of a pattern, as in `let (a, b) = ..`.
            SyntaxKind::Parenthesized | SyntaxKind::Destructuring => {}
            SyntaxKind::Spread
                if matches!(outer, Some(SyntaxKind::Params | SyntaxKind::Destructuring)) => {}
            SyntaxKind::Named if is_first => {
                return match outer? {
                    SyntaxKind::Params => Some(Role::Given),
                    SyntaxKind::Args | SyntaxKind::MathArgs => {
                        Some(Role::Argument(parent.parent()?.parent()?.clone()))
                    }
                    _ => None,
                };
            }
            SyntaxKind::Named if outer == Some(SyntaxKind::Destructuring) => {}
            SyntaxKind::Params | SyntaxKind::RenamedImportItem => return Some(Role::Given),
            SyntaxKind::Closure if is_first => return Some(Role::Given),
            SyntaxKind::LetBinding if !after(SyntaxKind::Eq) => return Some(Role::Given),
            SyntaxKind::ForLoop if !after(SyntaxKind::In) => return Some(Role::Given),
            SyntaxKind::ModuleImport if after(SyntaxKind::As) => return Some(Role::Given),
            SyntaxKind::FieldAccess | SyntaxKind::MathFieldAccess if !is_first => {
                return Some(Role::Member(parent));
            }
            SyntaxKind::ImportItemPath => return Some(Role::Item(parent)),
            _ => return Some(Role::Use),
        }
        node = parent;
    }
}

fn is_name(kind: SyntaxKind) -> bool {
    matches!(kind, SyntaxKind::Ident | SyntaxKind::MathIdent)
}

fn leaves(node: &LinkedNode, visit: &mut impl FnMut(&LinkedNode)) {
    if node.get().children().len() == 0 {
        visit(node);
    }
    for child in node.children() {
        leaves(&child, visit);
    }
}

/// `a.b.c` as its names, if it's nothing but names.
fn path_of(node: &SyntaxNode) -> Option<Vec<EcoString>> {
    if is_name(node.kind()) {
        return Some(vec![node.leaf_text().clone()]);
    }
    if !matches!(
        node.kind(),
        SyntaxKind::FieldAccess | SyntaxKind::MathFieldAccess
    ) {
        return None;
    }
    let mut names = path_of(node.children().next()?)?;
    names.push(node.children().next_back()?.leaf_text().clone());
    Some(names)
}

/// Where the names that the import `node` of `file` brings in come from.
fn origin(node: &LinkedNode, file: FileId) -> Option<Origin> {
    let import: ast::ModuleImport = node.get().cast()?;
    let source = import.source();
    let span = source.to_untyped().span();
    if let ast::Expr::Str(string) = source {
        let path = string.get();
        if !path.starts_with('@') {
            let resolved = PathOrStr::Str(path.as_str().into()).resolve(file).ok()?;
            return Some(Origin::File(resolved.intern()));
        }
    } else if let Some(names) = path_of(source.to_untyped()) {
        let pos = node.offset();
        return Some(Origin::Named(Path { names, pos }, span));
    }
    Some(Origin::Run(span))
}

/// Adds the names that `node` and everything in it give, where `end` is how far
/// those of the part it's in are visible.
fn collect(node: &LinkedNode, file: FileId, end: usize, out: &mut Vec<Binding>) {
    let range = |ident: ast::Ident| node.find(ident.span()).map(|n| n.range());
    let value = |ident: ast::Ident, visible: Range<usize>| Binding {
        name: Some(ident.get().clone()),
        visible,
        at: range(ident),
        is: Is::Value {
            params: vec![],
            alias: None,
        },
    };
    let after = node.range().end..end;
    let mut inner_end = end;
    match node.kind() {
        SyntaxKind::CodeBlock | SyntaxKind::ContentBlock => inner_end = node.range().end,
        SyntaxKind::LetBinding => {
            let Some(binding) = node.get().cast::<ast::LetBinding>() else {
                return;
            };
            if let ast::LetBindingKind::Normal(pattern) = binding.kind() {
                let first = out.len();
                out.extend(
                    pattern
                        .bindings()
                        .into_iter()
                        .map(|i| value(i, after.clone())),
                );
                if let ast::Pattern::Normal(_) = pattern {
                    if let Some(binding) = out.get_mut(first) {
                        let init = node.children().next_back();
                        binding.is = Is::Value {
                            params: vec![],
                            alias: init.and_then(|init| alias(&init)),
                        };
                    }
                }
            }
        }
        SyntaxKind::Closure => {
            let (Some(closure), Some(body)) = (
                node.get().cast::<ast::Closure>(),
                node.children().next_back(),
            ) else {
                return;
            };
            // It can call itself, and its parameters can have its own name.
            let own = closure.name().map(|name| {
                out.push(value(name, body.offset()..end));
                out.len() - 1
            });
            let first = out.len();
            for param in closure.params().children() {
                let idents = match param {
                    ast::Param::Pos(pattern) => pattern.bindings(),
                    ast::Param::Named(named) => vec![named.name()],
                    ast::Param::Spread(spread) => spread.sink_ident().into_iter().collect(),
                };
                out.extend(idents.into_iter().map(|i| value(i, body.range())));
            }
            if let Some(own) = own {
                out[own].is = Is::Value {
                    params: (first..out.len()).collect(),
                    alias: None,
                };
            }
        }
        SyntaxKind::ForLoop => {
            if let (Some(each), Some(body)) = (
                node.get().cast::<ast::ForLoop>(),
                node.children().next_back(),
            ) {
                let idents = each.pattern().bindings();
                out.extend(idents.into_iter().map(|i| value(i, body.range())));
            }
        }
        SyntaxKind::ModuleImport => {
            let (Some(import), Some(origin)) =
                (node.get().cast::<ast::ModuleImport>(), origin(node, file))
            else {
                return;
            };
            let module = |name: Option<EcoString>, at| Binding {
                name,
                visible: after.clone(),
                at,
                is: Is::Module(origin.clone()),
            };
            match (import.new_name(), import.imports()) {
                (Some(name), _) => out.push(module(Some(name.get().clone()), range(name))),
                (None, None) => {
                    if let Ok(name) = import.bare_name() {
                        out.push(module(Some(name), None));
                    }
                }
                _ => {}
            }
            match import.imports() {
                Some(ast::Imports::Wildcard) => out.push(module(None, None)),
                Some(ast::Imports::Items(items)) => out.extend(items.iter().map(|item| Binding {
                    name: Some(item.bound_name().get().clone()),
                    visible: after.clone(),
                    at: match item {
                        ast::ImportItem::Simple(_) => None,
                        ast::ImportItem::Renamed(item) => range(item.new_name()),
                    },
                    is: Is::Item(
                        origin.clone(),
                        item.path().iter().map(|i| i.get().clone()).collect(),
                    ),
                })),
                None => {}
            }
        }
        _ => {}
    }
    for child in node.children() {
        collect(&child, file, inner_end, out);
    }
}

/// What a name given to `init` is another name for.
fn alias(init: &LinkedNode) -> Option<Path> {
    let pos = init.offset();
    if init.kind() != SyntaxKind::FuncCall {
        let names = path_of(init.get())?;
        return Some(Path { names, pos });
    }
    let mut names = path_of(init.children().next()?.get())?;
    let with = names.pop()?;
    (with == "with" && !names.is_empty()).then_some(Path { names, pos })
}

/* ---------- Labels ---------- */

/// A label as it's written: the bytes of its name, and whether it's put on
/// something there rather than referred to.
type LabelUse = (Range<usize>, bool);

/// The label written at `leaf`: `<name>`, `@name` or `label("name")`.
fn label_at(leaf: &LinkedNode) -> Option<(EcoString, LabelUse)> {
    let range = leaf.range();
    let text = leaf.leaf_text();
    let is_put = |node: &LinkedNode| {
        matches!(
            node.parent_kind(),
            Some(SyntaxKind::Markup | SyntaxKind::Code)
        )
    };
    match leaf.kind() {
        SyntaxKind::Label => {
            let name = text.strip_prefix('<')?.strip_suffix('>')?;
            Some((name.into(), (range.start + 1..range.end - 1, is_put(leaf))))
        }
        SyntaxKind::RefMarker => Some((
            text.strip_prefix('@')?.into(),
            (range.start + 1..range.end, false),
        )),
        SyntaxKind::Str => {
            let args = leaf.parent().filter(|p| p.kind() == SyntaxKind::Args)?;
            let call = args.parent()?;
            let is_label = call.children().next()?.leaf_text() == "label";
            let name = text.strip_prefix('"')?.strip_suffix('"')?;
            (is_label && !name.contains('\\'))
                .then(|| (name.into(), (range.start + 1..range.end - 1, is_put(call))))
        }
        _ => None,
    }
}

fn labels(source: &Source, name: &str) -> Vec<LabelUse> {
    let mut found = vec![];
    if source.text().contains(name) {
        leaves(&LinkedNode::new(source.root()), &mut |leaf| {
            found.extend(label_at(leaf).filter(|(n, _)| n == name).map(|(_, l)| l));
        });
    }
    found
}

/// The files of every document that `file` is part of. Two papers in one folder
/// can each have an `<intro>`. `compiled` are the files of the last compile,
/// which also knows of those whose paths are worked out.
fn documents(
    world: &EditorWorld,
    files: &[FileId],
    file: FileId,
    compiled: &[FileId],
) -> Vec<FileId> {
    let mut leads: HashMap<FileId, Vec<FileId>> = HashMap::new();
    for &id in files {
        let Ok(source) = world.source(id) else {
            continue;
        };
        let text = source.text();
        if !text.contains("include") && !text.contains("import") {
            continue;
        }
        let to = leads.entry(id).or_default();
        leaves(&LinkedNode::new(source.root()), &mut |leaf| {
            let is_path = matches!(
                leaf.parent_kind(),
                Some(SyntaxKind::ModuleInclude | SyntaxKind::ModuleImport)
            );
            if let (true, Some(string)) = (is_path, leaf.get().cast::<ast::Str>()) {
                let path = PathOrStr::Str(string.get().as_str().into());
                to.extend(path.resolve(id).map(|path| path.intern()));
            }
        });
    }
    if let Some(main) = compiled.iter().find(|&&id| id == world.main()) {
        leads.entry(*main).or_default().extend(compiled);
    }
    let reach = |start: FileId| {
        let mut seen = HashSet::from([start]);
        let mut next = vec![start];
        while let Some(id) = next.pop() {
            let to = leads.get(&id).into_iter().flatten();
            next.extend(to.filter(|&&to| seen.insert(to)));
        }
        seen
    };
    let mut found = HashSet::from([file]);
    for &start in files {
        if !found.contains(&start) || start == file {
            let reached = reach(start);
            if reached.contains(&file) {
                found.extend(reached);
            }
        }
    }
    files
        .iter()
        .copied()
        .filter(|id| found.contains(id))
        .collect()
}

/* ---------- Listing and renaming ---------- */

/// A label or name, and everywhere it's written.
pub struct Found {
    is_label: bool,
    name: EcoString,
    /// By file, in the order they're written; and whether it's defined there.
    uses: Vec<(FileId, Range<usize>, bool)>,
    meaning: Option<Meaning>,
}

struct Edit {
    file: FileId,
    range: Range<usize>,
    insert: String,
}

/// A place in the project's text, in UTF-16.
#[derive(Serialize)]
struct Place {
    /// `None` for the untitled document.
    path: Option<String>,
    from: usize,
    to: usize,
}

fn place(world: &EditorWorld, source: &Source, range: &Range<usize>) -> Option<Place> {
    let lines = source.lines();
    Some(Place {
        path: world
            .path_for_id(source.id())
            .map(|p| p.to_string_lossy().into_owned()),
        from: lines.byte_to_utf16(range.start)?,
        to: lines.byte_to_utf16(range.end)?,
    })
}

/// What the frontend shows of a label or a name.
#[derive(Serialize)]
pub struct Description {
    name: EcoString,
    kind: &'static str,
    /// Why it can't be renamed, if it can't.
    fixed: Option<String>,
    uses: Vec<DescribedUse>,
}

#[derive(Serialize)]
struct DescribedUse {
    #[serde(flatten)]
    place: Place,
    /// From 1.
    line: usize,
    /// The line it's in, from a little before it.
    text: String,
    /// Whether it's defined here.
    defines: bool,
}

pub fn describe(world: &EditorWorld, found: &Found) -> Description {
    let mut line = 1;
    let mut counted = (None, 0); // the lines counted so far, and in which file
    let uses = found.uses.iter().filter_map(|(file, range, defines)| {
        let source = world.source(*file).ok()?;
        let text = source.text();
        if counted.0 != Some(*file) {
            counted = (Some(*file), 0);
            line = 1;
        }
        line += text[counted.1..range.start].matches('\n').count();
        counted.1 = range.start;
        let start = text[..range.start].rfind('\n').map_or(0, |at| at + 1);
        let end = text[range.end..]
            .find('\n')
            .map_or(text.len(), |at| range.end + at);
        let before = text[start..range.start].trim_start();
        let shown = before
            .char_indices()
            .rev()
            .nth(39)
            .map_or(before, |(at, _)| &before[at..]);
        let dots = if shown.len() < before.len() {
            "…"
        } else {
            ""
        };
        let rest: String = text[range.start..end].chars().take(120).collect();
        Some(DescribedUse {
            place: place(world, &source, range)?,
            line,
            text: format!("{dots}{shown}{}", rest.trim_end()),
            defines: *defines,
        })
    });
    Description {
        name: found.name.clone(),
        kind: if found.is_label { "label" } else { "name" },
        uses: uses.collect(),
        fixed: check(world, found).err(),
    }
}

/// An edit for the frontend.
#[derive(Serialize)]
pub struct Change {
    #[serde(flatten)]
    place: Place,
    /// What's there now, which the frontend makes sure of.
    expect: String,
    insert: String,
}

/// What's at `cursor` of `source`, wherever it's written in `files`.
pub fn find(
    world: &EditorWorld,
    files: &[FileId],
    compiled: &[FileId],
    source: &Source,
    cursor: usize,
) -> Option<Found> {
    let root = LinkedNode::new(source.root());
    let at = |side| root.leaf_at(cursor, side);
    let is_one = |leaf: &LinkedNode| is_name(leaf.kind()) || label_at(leaf).is_some();
    let leaf = at(Side::After)
        .filter(is_one)
        .or_else(|| at(Side::Before).filter(is_one))?;

    if let Some((name, _)) = label_at(&leaf) {
        let mut uses = vec![];
        for id in documents(world, files, source.id(), compiled) {
            if let Ok(source) = world.source(id) {
                let found = labels(&source, &name);
                uses.extend(found.into_iter().map(|(range, put)| (id, range, put)));
            }
        }
        return Some(Found {
            is_label: true,
            name,
            uses,
            meaning: None,
        });
    }

    let names = Names::new(world, HashMap::new());
    let name = leaf.leaf_text().clone();
    let meaning = names.meaning(source.id(), &leaf);
    let mut uses = vec![];
    if let Some(Meaning::Binding(..)) = &meaning {
        let given = names.given_at(meaning.as_ref()?);
        for &id in files {
            for (range, found) in names.uses(id, &name) {
                if found == meaning {
                    let is_given = given.as_ref().is_some_and(|(f, r)| *f == id && *r == range);
                    uses.push((id, range, is_given));
                }
            }
        }
    }
    Some(Found {
        is_label: false,
        name,
        uses,
        meaning,
    })
}

/// The edits that rename `found` to `to`, or why it can't be.
pub fn rename(
    world: &EditorWorld,
    files: &[FileId],
    compiled: &[FileId],
    source: &Source,
    found: &Found,
    to: &str,
) -> Result<Vec<Change>, String> {
    let edits = plan(world, files, compiled, source, found, to)?;
    let changes = edits.into_iter().map(|edit| {
        let source = world.source(edit.file).ok()?;
        Some(Change {
            place: place(world, &source, &edit.range)?,
            expect: source.text().get(edit.range)?.into(),
            insert: edit.insert,
        })
    });
    changes
        .collect::<Option<_>>()
        .ok_or_else(|| "The text has changed.".into())
}

fn plan(
    world: &EditorWorld,
    files: &[FileId],
    compiled: &[FileId],
    source: &Source,
    found: &Found,
    to: &str,
) -> Result<Vec<Edit>, String> {
    let name = &found.name;
    if found.is_label {
        check_label(found)?;
        // Written after an @, a name ends before a full stop or a colon.
        if !is_valid_label_literal_id(to) || to.ends_with(['.', ':']) {
            return Err(
                "A label is made of letters, digits, “-”, “_”, “:” and “.”, and ends with none of the last two."
                    .into(),
            );
        }
        for id in documents(world, files, source.id(), compiled) {
            if to != name.as_str() && world.source(id).is_ok_and(|s| !labels(&s, to).is_empty()) {
                return Err(format!("There's a “{to}” already."));
            }
        }
        return Ok(plain_edits(found, to));
    }

    let names = Names::new(world, HashMap::new());
    check_name(&names, found)?;
    let parsed = typst::syntax::parse_code(to);
    let is_one_name =
        parsed.children().len() == 1 && parsed.children().all(|c| c.kind() == SyntaxKind::Ident);
    if !is_ident(to) || !is_one_name {
        return Err(format!("“{to}” can't be a name."));
    }
    let mut edits = plain_edits(found, to);
    for edit in &mut edits {
        let index = names.index(edit.file).ok_or("The file couldn't be read.")?;
        let root = LinkedNode::new(index.source.root());
        let leaf = root
            .leaf_at(edit.range.start, Side::After)
            .ok_or("The text has changed.")?;
        if leaf.kind() == SyntaxKind::MathIdent {
            let math = typst::syntax::parse_math(to);
            let is_one = math.children().len() == 1
                && math.children().all(|c| c.kind() == SyntaxKind::MathIdent);
            if !is_one {
                return Err(format!(
                    "“{name}” is used in math, where a name is at least two letters or digits, without “-” or “_”."
                ));
            }
        }
        if takes_key(world, &leaf) {
            edit.insert = format!("{name}: {to}");
        }
    }
    check_rename(&names, files, found, &edits, to)?;
    Ok(edits)
}

/// Whether `found` is something that can have another name, or why not.
fn check(world: &EditorWorld, found: &Found) -> Result<(), String> {
    if found.is_label {
        check_label(found)
    } else {
        check_name(&Names::new(world, HashMap::new()), found)
    }
}

fn check_label(found: &Found) -> Result<(), String> {
    match found.uses.iter().any(|(.., put)| *put) {
        true => Ok(()),
        false => Err(format!(
            "“{}” isn't a label in this document. If it's a source, its name is in the bibliography's file.",
            found.name
        )),
    }
}

fn check_name(names: &Names, found: &Found) -> Result<(), String> {
    let name = &found.name;
    match &found.meaning {
        None => Err(format!("“{name}” isn't defined in this project.")),
        Some(Meaning::Elsewhere) => Err(format!(
            "“{name}” comes from a package. To call it something else here, import it with “as”."
        )),
        Some(meaning) => match names.given_at(meaning) {
            Some(_) => Ok(()),
            None => Err(format!(
                "“{name}” is named after its file. Rename the file, or import it with “as”."
            )),
        },
    }
}

fn plain_edits(found: &Found, to: &str) -> Vec<Edit> {
    let uses = found.uses.iter();
    uses.map(|(file, range, _)| Edit {
        file: *file,
        range: range.clone(),
        insert: to.into(),
    })
    .collect()
}

/// Whether `leaf` takes the value of that name out of a dictionary, as `a` does
/// in `let (a, b) = (a: 1, b: 2)`. It has to become `a: new` then.
fn takes_key(world: &EditorWorld, leaf: &LinkedNode) -> bool {
    let Some(pattern) = leaf
        .parent()
        .filter(|p| p.kind() == SyntaxKind::Destructuring)
    else {
        return false;
    };
    let Some(binding) = pattern
        .parent()
        .filter(|p| p.kind() == SyntaxKind::LetBinding)
    else {
        return false;
    };
    let Some(init) = binding.children().next_back() else {
        return false;
    };
    let values = typst_ide::analyze_expr(world, &init);
    matches!(values.first(), Some((Value::Dict(_), _)))
}

/// Makes the edits on a copy, and looks whether every name still means what it
/// did, and the renamed ones what they should.
fn check_rename(
    before: &Names,
    files: &[FileId],
    found: &Found,
    edits: &[Edit],
    to: &str,
) -> Result<(), String> {
    let mut changed = HashMap::new();
    for edit in edits.iter().rev() {
        let index = before
            .index(edit.file)
            .ok_or("The file couldn't be read.")?;
        let source = changed
            .entry(edit.file)
            .or_insert_with(|| index.source.text().to_string());
        source.replace_range(edit.range.clone(), &edit.insert);
    }
    let changed = changed
        .into_iter()
        .map(|(file, text)| (file, Source::new(file, text)))
        .collect();
    let after = Names::new(before.world, changed);

    // Where what's at `pos` is after the edits.
    let map = |file: FileId, pos: usize| {
        let mut moved = pos;
        for edit in edits
            .iter()
            .filter(|e| e.file == file && e.range.start <= pos)
        {
            let is_it = edit.range.start == pos;
            let grown = if is_it {
                edit.insert.len() - to.len()
            } else {
                edit.insert.len()
            };
            moved = moved + grown - if is_it { 0 } else { edit.range.len() };
        }
        moved
    };
    let is_edited = |file: FileId, range: &Range<usize>| {
        edits.iter().any(|e| e.file == file && e.range == *range)
    };
    for &file in files {
        let mut expected = vec![];
        for name in [found.name.as_str(), to] {
            for (range, meaning) in before.uses(file, name) {
                let name = if is_edited(file, &range) { to } else { name };
                expected.push((map(file, range.start), name, before.identity(&meaning, map)));
            }
        }
        // The keys that were written in front of new names, which mean nothing.
        for edit in edits.iter().filter(|e| e.file == file && e.insert != to) {
            let before_name = edit.insert.len() - to.len();
            let key = map(file, edit.range.start) - before_name;
            expected.push((key, found.name.as_str(), (0, None)));
        }
        let mut now = vec![];
        for name in [found.name.as_str(), to] {
            for (range, meaning) in after.uses(file, name) {
                now.push((range.start, name, after.identity(&meaning, |_, at| at)));
            }
        }
        expected.sort();
        expected.dedup();
        now.sort();
        now.dedup();
        if expected != now {
            return Err(format!(
                "“{to}” already means something else where “{}” is used.",
                found.name
            ));
        }
    }
    Ok(())
}

/* ---------- Parts of a file ---------- */

/// What ties a part of a file to the rest of it, for one that's to be a file of
/// its own.
#[derive(Serialize)]
pub struct Ties {
    /// The file's imports that it needs, as UTF-16 offsets.
    imports: Vec<(usize, usize)>,
    /// What it uses of what the file defines before it.
    uses: BTreeSet<EcoString>,
    /// What it defines or imports that's used after it.
    gives: BTreeSet<EcoString>,
    /// Whether it has set or show rules that go on after it.
    rules: bool,
}

pub fn ties(world: &EditorWorld, source: &Source, part: Range<usize>) -> Option<Ties> {
    let names = Names::new(world, HashMap::new());
    let file = source.id();
    let root = LinkedNode::new(source.root());
    let index = names.index(file)?;
    // The names in `range`, each with what gives it its meaning.
    let uses = |range: &Range<usize>| {
        let mut found = vec![];
        let is_in = |node: &LinkedNode| range.start <= node.offset() && node.offset() < range.end;
        for node in root.children().filter(is_in) {
            leaves(&node, &mut |leaf| {
                if is_name(leaf.kind()) && matches!(role(leaf), Some(Role::Use)) {
                    let name = leaf.leaf_text();
                    if let Some((i, _)) = names.bound(file, name, leaf.offset(), 0) {
                        found.push((name.clone(), &index.bindings[i]));
                    }
                }
            });
        }
        found
    };

    let mut ties = Ties {
        imports: vec![],
        uses: BTreeSet::new(),
        gives: BTreeSet::new(),
        rules: false,
    };
    let mut imports = BTreeMap::new();
    let mut parts = vec![part.clone()];
    while let Some(part) = parts.pop() {
        for (name, binding) in uses(&part) {
            // What an import gives is there from its end on.
            let given = binding.visible.start;
            if given > part.start {
                continue;
            }
            let mut nodes = root.children();
            let import =
                nodes.find(|n| n.kind() == SyntaxKind::ModuleImport && n.range().end == given);
            match import.map(|node| node.range()) {
                // What that needs in turn: `import a: b` after `import "a.typ"`.
                Some(range) if imports.insert(range.start, range.end).is_none() => {
                    parts.push(range)
                }
                Some(_) => {}
                None => drop(ties.uses.insert(name)),
            }
        }
    }
    let lines = source.lines();
    for (start, end) in imports {
        let start = start - usize::from(source.text()[..start].ends_with('#'));
        let range = (lines.byte_to_utf16(start)?, lines.byte_to_utf16(end)?);
        ties.imports.push(range);
    }

    let rest = part.end..source.text().len();
    for (name, binding) in uses(&rest) {
        if part.start < binding.visible.start && binding.visible.start <= part.end {
            ties.gives.insert(name);
        }
    }
    let is_rule = |node: LinkedNode| {
        matches!(node.kind(), SyntaxKind::SetRule | SyntaxKind::ShowRule)
            && part.contains(&node.offset())
    };
    ties.rules = !source.text()[rest].trim().is_empty() && root.children().any(is_rule);
    Some(ties)
}
