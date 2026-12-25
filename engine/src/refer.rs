//! What a document can refer to: its headings, figures and equations, whatever
//! else has a label, and the sources in its bibliography.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use typst::comemo::Track;
use typst::foundations::{Content, Label, NativeElement, Selector, StyleChain};
use typst::introspection::{Introspector, MetadataElem};
use typst::math::EquationElem;
use typst::model::{BibliographyElem, FigureElem, FootnoteElem, HeadingElem, Refable};
use typst::syntax::ast::{self, AstNode};
use typst::syntax::{FileId, Span, SyntaxKind};
use typst::World;
use typst_layout::PagedDocument;

use crate::ide::{self, Place};
use crate::typst_world::EditorWorld;

#[derive(Serialize)]
pub struct Target {
    /// "heading", "figure", "table", "equation", "source" or "other".
    kind: &'static str,
    label: Option<String>,
    /// The heading, the caption, the source's title: what it's known by.
    text: String,
    /// 0-based page index; none for a source.
    page: Option<usize>,
    /// Whether `@label` works for it. Only a link does for the others, such as a
    /// heading without a number.
    numbered: bool,
    /// Where a label for it would go, if it has none.
    place: Option<Place>,
    /// What's written right before that, to see that it's still the place.
    before: Option<String>,
}

/// What can be referred to, in the order of the document. Of things without a
/// label, only those which can be given one are there.
pub fn list(world: &EditorWorld, doc: &PagedDocument) -> Vec<Target> {
    let introspector = doc.introspector();
    let mut elements = vec![];
    let mut seen = HashSet::new();
    let selectors = [HeadingElem::ELEM, FigureElem::ELEM, EquationElem::ELEM];
    let known = selectors.map(|elem| introspector.query(&Selector::Elem(elem, None)));
    let labelled = introspector.query_labelled();
    for content in known.iter().flatten().chain(&labelled) {
        let Some(location) = content.location() else {
            continue;
        };
        if content.is::<MetadataElem>() || !seen.insert(location) {
            continue;
        }
        let at = introspector.position(location);
        let at = at.map(|at| (at.page, at.point));
        elements.push((at, content));
    }
    // Stable, so what has no position stays where it was.
    elements.sort_by(|(a, _), (b, _)| match (a, b) {
        (Some((p, a)), Some((q, b))) => p.cmp(q).then(a.y.cmp(&b.y)),
        (a, b) => b.is_some().cmp(&a.is_some()),
    });

    // The same text can make several, in a loop: a label there is on all of them.
    let mut times: HashMap<Span, usize> = HashMap::new();
    for (_, content) in &elements {
        *times.entry(content.span()).or_default() += 1;
    }

    let mut labels: HashSet<Label> = HashSet::new();
    let mut found = vec![];
    for (at, content) in elements {
        let label = content.label();
        if label.is_some_and(|label| !labels.insert(label)) {
            continue;
        }
        let (kind, text) = describe(content);
        let numbered = content.is::<FootnoteElem>()
            || content
                .with::<dyn Refable>()
                .is_some_and(|it| it.numbering().is_some());
        let place = match label {
            None if kind == "equation" && !(numbered && is_block(content)) => continue,
            None if times[&content.span()] > 1 => continue,
            None => match label_place(world, content.span(), kind) {
                Some(place) => Some(place),
                None => continue,
            },
            Some(_) => None,
        };
        let (place, before) = place.unzip();
        found.push(Target {
            kind,
            label: label.map(|label| label.resolve().to_string()),
            text,
            page: at.map(|(page, _)| page.get() - 1),
            numbered,
            place,
            before,
        });
    }

    for (key, title) in BibliographyElem::keys((&**introspector as &dyn Introspector).track()) {
        if labels.insert(key) {
            found.push(Target {
                kind: "source",
                label: Some(key.resolve().to_string()),
                text: title.unwrap_or_default().trim().to_string(),
                page: None,
                numbered: true,
                place: None,
                before: None,
            });
        }
    }
    found
}

/// Says what's wrong with the bibliography `text`, if Typst can't read it.
pub fn check_sources(text: &str) -> Option<String> {
    let errors = hayagriva::io::from_biblatex_str(text).err()?;
    Some(errors.first()?.to_string())
}

/// Whether an equation is on its own, rather than part of a sentence.
fn is_block(content: &Content) -> bool {
    let equation = content.to_packed::<EquationElem>();
    equation.is_some_and(|equation| equation.block.get(StyleChain::default()))
}

/// What an element is, and what it says.
fn describe(content: &Content) -> (&'static str, String) {
    let (kind, text) = if let Some(heading) = content.to_packed::<HeadingElem>() {
        ("heading", heading.body.plain_text())
    } else if let Some(figure) = content.to_packed::<FigureElem>() {
        let caption = figure.caption.get_ref(StyleChain::default()).as_ref();
        let is_table = figure.body.is::<typst::model::TableElem>();
        (
            if is_table { "table" } else { "figure" },
            caption.map_or_else(
                || figure.body.plain_text(),
                |caption| caption.body.plain_text(),
            ),
        )
    } else if let Some(equation) = content.to_packed::<EquationElem>() {
        ("equation", equation.body.plain_text())
    } else {
        ("other", content.plain_text())
    };
    // A line of it is enough to know it by.
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let short = match text.char_indices().nth(200) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text,
    };
    (kind, short)
}

/// Where a label goes for what's written at `span`, if one can be put there: right
/// after it, in markup, and not in something that's used from elsewhere.
fn label_place(world: &EditorWorld, span: Span, kind: &str) -> Option<(Place, String)> {
    let id: FileId = span.id()?;
    if !matches!(id.root(), typst::syntax::VirtualRoot::Project) {
        return None;
    }
    let source = world.source(id).ok()?;
    let node = source.find(span)?;
    match node.kind() {
        SyntaxKind::Heading => {}
        SyntaxKind::Equation if kind == "equation" => {}
        SyntaxKind::FuncCall => {
            // A bibliography makes a heading too, which isn't what the label
            // would be on.
            let callee = node.cast::<ast::FuncCall>()?.callee().to_untyped();
            let name = callee.full_text();
            let made = if kind == "table" { "figure" } else { kind };
            if name.rsplit('.').next() != Some(made) {
                return None;
            }
        }
        _ => return None,
    }
    if node.parent()?.kind() != SyntaxKind::Markup {
        return None;
    }
    let mut above = node.parent().cloned();
    while let Some(parent) = above {
        let reused = matches!(
            parent.kind(),
            SyntaxKind::Closure
                | SyntaxKind::LetBinding
                | SyntaxKind::SetRule
                | SyntaxKind::ShowRule
                | SyntaxKind::ForLoop
                | SyntaxKind::WhileLoop
        );
        if reused {
            return None;
        }
        above = parent.parent().cloned();
    }
    let end = node.range().end;
    // The document can be older than the text, which may have a label by now.
    let next = node.next_sibling();
    if next.is_some_and(|next| next.kind() == SyntaxKind::Label) {
        return None;
    }
    let before: Vec<char> = source.text()[..end].chars().rev().take(24).collect();
    Some((
        ide::place(world, id, end)?,
        before.into_iter().rev().collect(),
    ))
}
