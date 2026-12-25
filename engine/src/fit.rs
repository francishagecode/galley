//! Documents laid out for a small screen, to be read rather than printed: a page as
//! wide as the screen and as long as it takes, one column, and text of a size that
//! suits the eyes. What a document says about its paper is left out of its sources;
//! everything else is as its author has it.

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

use parking_lot::Mutex;
use serde::Deserialize;
use typst::foundations::{Args, Array, Content, Func, Smart, Str, Type, Value};
use typst::layout::{
    Abs, Frame, FrameItem, FrameKind, Length, Margin, PageElem, Point, Rel, Sides, Size, Transform,
};
use typst::model::{Numbering, OutlineEntry};
use typst::syntax::ast;
use typst::syntax::{FileId, LinkedNode, Source, Span, Spanned, SyntaxKind};
use typst::utils::LazyHash;
use typst::Library;
use typst_layout::{Page, PagedDocument};

/// Typst's own text size, which most documents are close to.
pub const USUAL_TEXT: f64 = 11.0;

/// The screen, in any unit.
#[derive(Deserialize, Copy, Clone, PartialEq)]
pub struct Fit {
    width: f64,
    margin: f64,
    /// How large the document's body text should be.
    text: f64,
}

impl Fit {
    /// The page for it, when the document's body text is `body` points large.
    pub fn paper(self, body: f64) -> Paper {
        let scale = body / self.text.max(1.0);
        let width = (self.width * scale).clamp(80.0, 2000.0);
        Paper {
            width: Abs::pt(width),
            margin: Abs::pt((self.margin * scale).clamp(0.0, width / 4.0)),
        }
    }
}

#[derive(Copy, Clone, PartialEq)]
pub struct Paper {
    width: Abs,
    margin: Abs,
}

/// What of a world is different for such a document.
pub struct Fitted {
    pub paper: Paper,
    pub library: LazyHash<Library>,
    /// The sources as they are and as they're compiled.
    sources: Mutex<HashMap<FileId, (Source, Source)>>,
}

impl Fitted {
    pub fn new(paper: Paper) -> Self {
        let mut library = crate::typst_world::library();
        let length = |abs: Abs| Smart::Custom(Rel::from(Length::from(abs)));
        let styles = &mut library.styles;
        styles.set(PageElem::width, Smart::Custom(Length::from(paper.width)));
        styles.set(PageElem::height, Smart::Auto);
        styles.set(
            PageElem::margin,
            Smart::Custom(Margin::splat(Some(length(paper.margin)))),
        );
        // Not even the number of a page that has one.
        styles.set(PageElem::header, Smart::Custom(None));
        styles.set(PageElem::footer, Smart::Custom(None));
        // It's all one page, so a table of contents has no use for them either.
        if let Some(none) = no_number() {
            styles.set(PageElem::numbering, Some(none));
            styles.set(OutlineEntry::fill, None);
        }
        Self {
            paper,
            library: LazyHash::new(library),
            sources: Mutex::default(),
        }
    }

    pub fn source(&self, source: Source) -> Source {
        let mut sources = self.sources.lock();
        if let Some((from, fitted)) = sources.get(&source.id()) {
            if from.text() == source.text() {
                return fitted.clone();
            }
        }
        let room = self.paper.width - 2.0 * self.paper.margin;
        let fitted = match without_paper(&source, room) {
            Some(text) => Source::new(source.id(), text),
            None => source.clone(),
        };
        sources.insert(source.id(), (source, fitted.clone()));
        fitted
    }
}

/// A numbering that shows nothing: `().at.with(default: "")`, given the number.
fn no_number() -> Option<Numbering> {
    let at = Type::of::<Array>().scope().get("at")?.read().clone();
    let mut args = Args::new(Span::detached(), [Array::new()]);
    args.items.push(typst::foundations::Arg {
        span: Span::detached(),
        name: Some("default".into()),
        value: Spanned::detached(Value::Str(Str::new())),
    });
    let at: Func = at.cast().ok()?;
    Some(Numbering::Func(at.with(&mut args)))
}

// ---------------------------------------------------------------------------
// Sources

/// What `page` is told about paper, and what's printed around the text.
const PAPER: &[&str] = &[
    "paper",
    "width",
    "height",
    "flipped",
    "margin",
    "bleed",
    "binding",
    "columns",
    "numbering",
    "header",
    "header-ascent",
    "footer",
    "footer-descent",
    "background",
    "foreground",
];

/// `source`'s text with what only suits its paper blanked out. All that's left is
/// where it was, so places in the text stay what they are. `None` if there's nothing
/// to change.
fn without_paper(source: &Source, room: Abs) -> Option<String> {
    let mut changes = Vec::new();
    find_paper(&LinkedNode::new(source.root()), room, &mut changes);
    if changes.is_empty() {
        return None;
    }
    changes.sort_by_key(|(range, _)| range.start);
    let text = source.text();
    let mut out = String::with_capacity(text.len());
    for (range, new) in changes {
        // One may be within another, such as a picture in a header.
        if range.start < out.len() {
            continue;
        }
        out.push_str(&text[out.len()..range.start]);
        out.push_str(new);
        blank(&text[range.start + new.len()..range.end], &mut out);
    }
    out.push_str(&text[out.len()..]);
    Some(out)
}

/// Puts whitespace for `text`: as many lines, bytes and UTF-16 units.
fn blank(text: &str, out: &mut String) {
    for c in text.chars() {
        out.push_str(match c.len_utf8() {
            1 if c == '\n' || c == '\r' => {
                out.push(c);
                continue;
            }
            1 => " ",
            2 => "\u{a0}",
            3 => "\u{2003}",
            _ => "\u{a0}\u{a0}",
        });
    }
}

fn find_paper(node: &LinkedNode, room: Abs, changes: &mut Vec<(Range<usize>, &'static str)>) {
    let called = match node.kind() {
        SyntaxKind::SetRule => node.cast::<ast::SetRule>().map(|rule| rule.target()),
        SyntaxKind::FuncCall => node.cast::<ast::FuncCall>().map(|call| call.callee()),
        _ => None,
    };
    let args = node
        .children()
        .find(|child| child.kind() == SyntaxKind::Args);
    if let (Some(name), Some(args)) = (called.and_then(name_of), args) {
        for arg in args.children() {
            let range = arg.range();
            match (name, arg.kind()) {
                (_, SyntaxKind::Named) => {
                    let Some(named) = arg.cast::<ast::Named>() else {
                        continue;
                    };
                    let given = named.name();
                    let blanked = match name {
                        "page" => PAPER.contains(&given.as_str()),
                        "par" => given.as_str() == "justify",
                        "figure" => given.as_str() == "placement",
                        _ => false,
                    };
                    if blanked {
                        changes.push((range.start..end_with_comma(&arg), ""));
                    } else if matches!(name, "image" | "block" | "box" | "rect" | "ellipse")
                        && given.as_str() == "width"
                        && is_wider(named.expr(), room)
                    {
                        let value = arg.children().next_back().expect("it has a value").range();
                        let all = if value.len() < 4 { "99%" } else { "100%" };
                        changes.push((value, all));
                    }
                }
                // `page("a5")`
                ("page", SyntaxKind::Str) => changes.push((range.start..end_with_comma(&arg), "")),
                // `columns(2)`
                ("columns", SyntaxKind::Int) => changes.push((range, "1")),
                _ => {}
            }
        }
    }
    for child in node.children() {
        find_paper(&child, room, changes);
    }
}

/// The `page` of `page(…)`, `page.with(…)` and `std.page(…)`.
fn name_of(expr: ast::Expr<'_>) -> Option<&str> {
    match expr {
        ast::Expr::Ident(ident) => Some(ident.get().as_str()),
        ast::Expr::FieldAccess(access) => match access.field().get().as_str() {
            "with" => name_of(access.target()),
            field if name_of(access.target()) == Some("std") => Some(field),
            _ => None,
        },
        _ => None,
    }
}

/// Where the argument ends, or the comma after it if there's one.
fn end_with_comma(arg: &LinkedNode) -> usize {
    let mut next = arg.next_sibling();
    while let Some(node) = next {
        match node.kind() {
            SyntaxKind::Comma => return node.range().end,
            kind if kind.is_trivia() => next = node.next_sibling(),
            _ => break,
        }
    }
    arg.range().end
}

/// Whether it's a length, written out, that there's no room for.
fn is_wider(expr: ast::Expr, room: Abs) -> bool {
    let ast::Expr::Numeric(numeric) = expr else {
        return false;
    };
    let (value, unit) = numeric.get();
    let length = match unit {
        ast::Unit::Pt => Abs::pt(value),
        ast::Unit::Mm => Abs::mm(value),
        ast::Unit::Cm => Abs::cm(value),
        ast::Unit::In => Abs::inches(value),
        _ => return false,
    };
    length > room
}

// ---------------------------------------------------------------------------
// The document

/// How large most of the document's text is, in points.
pub fn body_text(doc: &PagedDocument) -> f64 {
    fn count(frame: &Frame, sizes: &mut HashMap<i64, usize>) {
        for (_, item) in frame.items() {
            match item {
                FrameItem::Group(group) => count(&group.frame, sizes),
                FrameItem::Text(text) => {
                    let tenths = (text.size.to_pt() * 10.0).round() as i64;
                    *sizes.entry(tenths).or_default() += text.glyphs.len();
                }
                _ => {}
            }
        }
    }
    let mut sizes = HashMap::new();
    for page in doc.pages() {
        count(&page.frame, &mut sizes);
    }
    let most = sizes
        .into_iter()
        .max_by_key(|&(size, glyphs)| (glyphs, size));
    most.map_or(USUAL_TEXT, |(size, _)| size as f64 / 10.0)
}

/// A piece of a page, which is far too long for one picture.
pub struct Slice {
    /// Where it's from.
    pub page: usize,
    pub top: Abs,
    /// The piece as a page of its own.
    pub piece: Page,
}

/// Cuts the document into pieces about as long as a phone's screen, between lines
/// where it can.
pub fn slices(doc: &PagedDocument) -> Vec<Slice> {
    let mut slices = Vec::new();
    for (index, page) in doc.pages().iter().enumerate() {
        let size = page.frame.size();
        let bottoms = cuts(&page.frame);
        let mut pieces = deal(&page.frame, Abs::zero(), &bottoms);
        let mut top = Abs::zero();
        for (number, bottom) in bottoms.into_iter().enumerate() {
            let mut frame = Frame::hard(Size::new(size.x, bottom - top));
            for (pos, item) in pieces.remove(&number).unwrap_or_default() {
                frame.push(Point::new(pos.x, pos.y - top), item);
            }
            let piece = Page {
                frame,
                bleed: Sides::splat(Abs::zero()),
                fill: page.fill.clone(),
                numbering: None,
                supplement: Content::empty(),
                number: 0,
            };
            slices.push(Slice {
                page: index,
                top,
                piece,
            });
            top = bottom;
        }
    }
    slices
}

/// Where the pieces of a page end; the last at the page's end.
fn cuts(frame: &Frame) -> Vec<Abs> {
    let height = frame.height();
    let usual = frame.width() * 2.0;
    let mut cuts = Vec::new();
    if height > usual * 1.5 {
        let mut spans = Vec::new();
        vertical_spans(frame, Transform::identity(), &mut spans);
        spans.sort_by_key(|span| span.0);
        // The middles of what's empty between them.
        let mut gaps = Vec::new();
        let mut end = Abs::zero();
        for (from, to) in spans {
            if from > end {
                gaps.push((end + from) / 2.0);
            }
            end = end.max(to);
        }
        let mut top = Abs::zero();
        while height - top > usual * 1.5 {
            let wanted = top + usual;
            let cut = gaps
                .iter()
                .copied()
                .filter(|gap| (top + usual * 0.5..top + usual * 1.5).contains(gap))
                .min_by_key(|&gap| (gap - wanted).abs())
                .unwrap_or(wanted);
            cuts.push(cut);
            top = cut;
        }
    }
    cuts.push(height);
    cuts
}

/// From where to where there's something to see, for everything in `frame`.
fn vertical_spans(frame: &Frame, ts: Transform, spans: &mut Vec<(Abs, Abs)>) {
    for (pos, item) in frame.items() {
        item_spans(
            item,
            ts.pre_concat(Transform::translate(pos.x, pos.y)),
            spans,
        );
    }
}

fn item_spans(item: &FrameItem, ts: Transform, spans: &mut Vec<(Abs, Abs)>) {
    let (from, to) = match item {
        FrameItem::Group(group) => {
            return vertical_spans(&group.frame, ts.pre_concat(group.transform), spans);
        }
        FrameItem::Text(text) => {
            // A lone sign may be a large one, as in equations.
            let (above, below) = if text.glyphs.len() < 4 {
                let bounds = text.bbox(); // upside down
                (-bounds.max.y, bounds.min.y)
            } else {
                (text.size, text.size * 0.35)
            };
            if !above.to_pt().is_finite() {
                return; // only spaces
            }
            let end = Point::new(text.width(), below);
            (Point::new(Abs::zero(), -above), end)
        }
        FrameItem::Shape(shape, _) => {
            let bounds = shape.bbox(true);
            (bounds.min, bounds.max)
        }
        FrameItem::Image(_, size, _) => (Point::zero(), size.to_point()),
        FrameItem::Link(..) | FrameItem::Tag(_) => return,
    };
    let corners = [from, to, Point::new(from.x, to.y), Point::new(to.x, from.y)];
    let ys = corners.map(|corner| corner.transform(ts).y);
    let least = ys.into_iter().min().expect("there are four");
    let most = ys.into_iter().max().expect("there are four");
    spans.push((least, most));
}

/// What's in `frame`, for each piece of the page that shows any of it. The frame is at
/// `y` on the page, whose pieces end at `bottoms`.
fn deal(frame: &Frame, y: Abs, bottoms: &[Abs]) -> BTreeMap<usize, Vec<(Point, FrameItem)>> {
    let mut pieces = BTreeMap::<usize, Vec<_>>::new();
    let mut spans = Vec::new();
    for (pos, item) in frame.items() {
        match item {
            FrameItem::Link(..) | FrameItem::Tag(_) => {}
            FrameItem::Group(group) if group.transform.is_identity() && group.clip.is_none() => {
                for (piece, inner) in deal(&group.frame, y + pos.y, bottoms) {
                    let mut group = group.clone();
                    group.frame = Frame::new(group.frame.size(), FrameKind::Hard);
                    group.frame.push_multiple(inner);
                    let group = (*pos, FrameItem::Group(group));
                    pieces.entry(piece).or_default().push(group);
                }
            }
            _ => {
                spans.clear();
                let at = Transform::translate(pos.x, y + pos.y);
                item_spans(item, at, &mut spans);
                let Some(from) = spans.iter().map(|span| span.0).min() else {
                    continue;
                };
                let to = spans.iter().map(|span| span.1).max().unwrap_or(from);
                let first = bottoms.partition_point(|&bottom| bottom <= from);
                for piece in first..bottoms.len() {
                    let top = piece.checked_sub(1).map_or(Abs::zero(), |i| bottoms[i]);
                    if top >= to {
                        break;
                    }
                    pieces.entry(piece).or_default().push((*pos, item.clone()));
                }
            }
        }
    }
    pieces
}
