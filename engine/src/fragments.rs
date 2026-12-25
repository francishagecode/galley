//! Pieces of the compiled document, for the visual editor: it shows an
//! equation, table or call where it's written as it looks on the page, by
//! cutting it out of the pages the last compile laid out. That costs no extra
//! compile, and it's always right about numbering, references and show rules.
//!
//! What came from where is known from two things Typst leaves in its pages:
//! text and images have the span of the source they're from, and most elements
//! have tags where they start and end. What a function of the document's own
//! made has neither (its spans are in the function), so that's found as
//! whatever is between what comes before the call and what comes after it.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::ops::Range;

use serde::{Deserialize, Serialize};
use typst::foundations::{Content, Smart};
use typst::introspection::{Location, Tag};
use typst::layout::{Abs, Frame, FrameItem, GroupItem, Point, Sides, Size, Transform};
use typst::model::{FootnoteEntry, ParElem};
use typst::syntax::{FileId, LinkedNode, Side, Span, SyntaxKind};
use typst::text::TextItem;
use typst::visualize::Curve;
use typst::{World, WorldExt};
use typst_layout::{Page, PagedDocument};
use typst_svg::SvgOptions;

use crate::typst_world::EditorWorld;
use crate::visual::{target_id, Rect};

/// Something to cut out: an equation, a reference, or a call or other code with
/// its `#`, in UTF-16 offsets into the file as last compiled.
#[derive(Deserialize)]
pub struct Request {
    from: u32,
    to: u32,
    /// It's in a line of text. If it was broken over lines, they're joined.
    #[serde(default)]
    inline: bool,
    /// Only its text is wanted.
    #[serde(default)]
    text: bool,
    /// The hash of the image the editor has, which isn't sent again.
    #[serde(default)]
    hash: Option<String>,
}

#[derive(Serialize)]
pub struct Fragments {
    /// The size of most of the document's text, in points.
    size: f64,
    /// For each request, or `None` when nothing on the pages came from it.
    items: Vec<Option<Fragment>>,
}

#[derive(Serialize)]
pub struct Fragment {
    hash: String,
    /// `None` when it's the one the editor has, or not wanted.
    svg: Option<String>,
    /// In points.
    width: f64,
    height: f64,
    /// How far down the baseline of its line of text is.
    baseline: f64,
    /// The size of its largest text.
    size: Option<f64>,
    /// Its text (the start of it, if it's long).
    text: String,
    /// It goes on on the next page; this is the part on the first.
    more: bool,
}

pub fn fragments(
    world: &EditorWorld,
    doc: &PagedDocument,
    path: Option<&str>,
    requests: &[Request],
) -> Result<Fragments, String> {
    let id = target_id(world, path)?;
    let source = world.source(id).map_err(|e| e.to_string())?;
    let lines = source.lines();
    let ranges: Vec<Range<usize>> = requests
        .iter()
        .map(|r| {
            let byte = |n: u32| lines.utf16_to_byte(n as usize).unwrap_or(0);
            byte(r.from)..byte(r.to)
        })
        .collect();

    let mut walk = Walk {
        world,
        id,
        ranges: &ranges,
        spans: HashMap::new(),
        pieces: Vec::new(),
        found: ranges.iter().map(|_| Found::default()).collect(),
        open: Vec::new(),
        notes: Vec::new(),
        sizes: HashMap::new(),
        page: 0,
        height: 0.0,
    };
    for (i, page) in doc.pages().iter().enumerate() {
        walk.page(i, page);
    }

    let size = walk.sizes.iter().max_by_key(|(_, n)| **n);
    let size = size.map_or(11.0, |(s, _)| *s as f64 / 100.0);
    let root = LinkedNode::new(source.root());
    let items = requests
        .iter()
        .zip(&ranges)
        .zip(&walk.found)
        .map(|((request, range), found)| {
            let mut own = found.tagged.clone();
            if !found.exact || own.is_empty() {
                own.extend(&found.spanned);
                own.sort_unstable();
                own.dedup();
            }
            let whole = if found.exact {
                found.is_on_one_page
            } else {
                code_at(&root, range).is_some_and(|call| between(&walk.pieces, &call, &mut own))
            };
            if !whole {
                own.retain(|i| {
                    let p = &walk.pieces[*i];
                    !p.in_margin || p.from.is_some_and(|from| range.contains(&from))
                });
            }
            cut(&walk.pieces, &own, &found.edges, request)
        })
        .collect();
    Ok(Fragments { size, items })
}

/// Something on a page, with where on the page and in the source it is.
struct Piece<'a> {
    page: usize,
    /// It's so near the top or bottom of the page that it's likely the page's
    /// header or footer, which come in between what goes on on the next page.
    in_margin: bool,
    ts: Transform,
    pos: Point,
    item: &'a FrameItem,
    /// Which of a run of text's glyphs: a run can come from several places.
    glyphs: Range<usize>,
    clip: Option<Rect>,
    /// Where in the file it came from.
    from: Option<usize>,
}

/// What's known about a request from walking the pages.
#[derive(Default)]
struct Found {
    /// The pieces between its tags, by index.
    tagged: Vec<usize>,
    /// The pieces with a span in it.
    spanned: Vec<usize>,
    /// Tags said where it starts and ends, so nothing is missing.
    exact: bool,
    is_on_one_page: bool,
    /// Where it starts and ends on the page, down it. Both are on the baseline of
    /// their line, unless there's nothing before or after it in a paragraph.
    edges: Vec<f64>,
}

/// An element that has started and not ended.
struct Open {
    location: Location,
    request: usize,
    page: usize,
}

struct Walk<'a> {
    world: &'a EditorWorld,
    id: FileId,
    ranges: &'a [Range<usize>],
    spans: HashMap<Span, Option<Range<usize>>>,
    pieces: Vec<Piece<'a>>,
    found: Vec<Found>,
    open: Vec<Open>,
    /// The footnotes whose notes have been laid out.
    notes: Vec<Range<usize>>,
    /// How many glyphs there are of each text size, in hundredths of a point.
    sizes: HashMap<u64, usize>,
    page: usize,
    height: f64,
}

impl<'a> Walk<'a> {
    fn page(&mut self, index: usize, page: &'a Page) {
        self.page = index;
        self.height = page.frame.height().to_pt();
        for (pos, item) in page.frame.items() {
            self.item(*pos, item, Transform::identity(), None);
        }
    }

    /// Where in the file `span` is, if it's this file's.
    fn range(&mut self, span: Span) -> Option<Range<usize>> {
        if span.id() != Some(self.id) {
            return None;
        }
        let world = self.world;
        self.spans
            .entry(span)
            .or_insert_with(|| world.range(span))
            .clone()
    }

    fn item(&mut self, pos: Point, item: &'a FrameItem, ts: Transform, clip: Option<Rect>) {
        match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                let clip = match &group.clip {
                    Some(_) => {
                        let area = Rect::new(ts, Point::zero(), group.frame.size());
                        match clip.map_or(Some(area), |c| c.intersect(area)) {
                            Some(area) => Some(area),
                            None => return,
                        }
                    }
                    None => clip,
                };
                for (pos, item) in group.frame.items() {
                    self.item(*pos, item, ts, clip);
                }
            }
            FrameItem::Text(run) => {
                *self
                    .sizes
                    .entry((run.size.to_pt() * 100.0).round() as u64)
                    .or_default() += run.glyphs.len();
                let mut start = 0;
                while start < run.glyphs.len() {
                    let span = run.glyphs[start].span.0;
                    let len = run.glyphs[start..]
                        .iter()
                        .take_while(|g| g.span.0 == span || g.span.0.is_detached())
                        .count()
                        .max(1);
                    let from = self
                        .range(span)
                        .map(|r| (r.start + usize::from(run.glyphs[start].span.1)).min(r.end));
                    self.piece(pos, item, ts, clip, start..start + len, from);
                    start += len;
                }
            }
            FrameItem::Shape(_, span) | FrameItem::Image(_, _, span) => {
                let from = self.range(*span).map(|r| r.start);
                self.piece(pos, item, ts, clip, 0..0, from);
            }
            FrameItem::Tag(Tag::Start(elem, _)) => {
                // A paragraph has the span of what's first in it.
                if elem.is::<ParElem>() {
                    return;
                }
                let Some(range) = self.range(elem.span()) else {
                    return;
                };
                // A note at the foot of the page, and the number before it, have
                // the span of the footnote, which is only its marker.
                if elem.is::<FootnoteEntry>() {
                    self.notes.push(range);
                    return;
                }
                if self.notes.contains(&range) {
                    return;
                }
                for (i, r) in self.ranges.iter().enumerate() {
                    if r.start <= range.start && range.end <= r.end {
                        let found = &mut self.found[i];
                        // All of the request but its `#` and `;`.
                        found.exact |= range.start <= r.start + 1 && range.end + 1 >= r.end;
                        if found.edges.is_empty() {
                            found.edges.push(pos.transform(ts).y.to_pt());
                        }
                        self.open.push(Open {
                            location: elem.location().expect("tags have locations"),
                            request: i,
                            page: self.page,
                        });
                    }
                }
            }
            FrameItem::Tag(Tag::End(location, ..)) => {
                for open in self.open.iter().filter(|o| o.location == *location) {
                    let found = &mut self.found[open.request];
                    found.is_on_one_page = open.page == self.page;
                    if found.is_on_one_page {
                        found.edges.push(pos.transform(ts).y.to_pt());
                    }
                }
                self.open.retain(|o| o.location != *location);
            }
            FrameItem::Link(..) => {}
        }
    }

    fn piece(
        &mut self,
        pos: Point,
        item: &'a FrameItem,
        ts: Transform,
        clip: Option<Rect>,
        glyphs: Range<usize>,
        from: Option<usize>,
    ) {
        let index = self.pieces.len();
        if let Some(from) = from {
            for (i, r) in self.ranges.iter().enumerate() {
                if r.contains(&from) {
                    self.found[i].spanned.push(index);
                }
            }
        }
        for open in &self.open {
            let tagged = &mut self.found[open.request].tagged;
            if tagged.last() != Some(&index) {
                tagged.push(index);
            }
        }
        let y = pos.transform(ts).y.to_pt();
        self.pieces.push(Piece {
            page: self.page,
            in_margin: y > 0.9 * self.height || y < 0.07 * self.height,
            ts,
            pos,
            item,
            glyphs,
            clip,
            from,
        });
    }
}

// ---------------------------------------------------------------------------
// What a call made.

/// The call (or other code) after the `#` at `range`.
fn code_at<'a>(root: &LinkedNode<'a>, range: &Range<usize>) -> Option<LinkedNode<'a>> {
    let hash = root.leaf_at(range.start, Side::After)?;
    if hash.kind() != SyntaxKind::Hash {
        return None;
    }
    hash.next_sibling()
}

/// Adds to `own`, the pieces that are known to be from `call`, the ones around
/// them that can't be from anything else: all between what's before it in its
/// markup and what's after. False when there's nothing after it on its page.
fn between(pieces: &[Piece], call: &LinkedNode, own: &mut Vec<usize>) -> bool {
    let Some(container) = call.parent() else {
        return false;
    };
    // Where the text next to the call is. Definitions aren't next to it: what
    // they make is wherever they're used.
    let is_text = |kid: &LinkedNode| {
        !matches!(
            kid.kind(),
            SyntaxKind::LetBinding | SyntaxKind::SetRule | SyntaxKind::ShowRule
        )
    };
    let siblings: Vec<_> = container
        .children()
        .filter(is_text)
        .map(|kid| kid.range())
        .collect();
    let at = call.offset();
    // Whether a piece is from before (`Less`) or after the call.
    let side = |p: &Piece| {
        let from = p.from?;
        let i = siblings.partition_point(|r| r.end <= from);
        let sibling = siblings.get(i).filter(|r| r.contains(&from))?;
        Some(sibling.start.cmp(&at)).filter(|o| o.is_ne())
    };

    let first_own = own.first().copied();
    let after = pieces
        .iter()
        .enumerate()
        .skip(own.last().map_or(0, |i| i + 1))
        .find(|(_, p)| side(p) == Some(Ordering::Greater))
        .map(|(i, _)| i);
    let before = pieces[..first_own.or(after).unwrap_or(pieces.len())]
        .iter()
        .rposition(|p| side(p) == Some(Ordering::Less));
    let start = match (before, first_own) {
        (Some(i), _) => i + 1,
        (None, Some(i)) => i,
        // Nothing before it and nothing of its own: no telling what it made.
        (None, None) => return false,
    };
    let Some(page) = pieces.get(first_own.unwrap_or(start)).map(|p| p.page) else {
        return false;
    };
    let known = first_own.zip(own.last().copied());
    let all = start..after.unwrap_or(pieces.len());
    let mut all: Vec<_> = all
        .filter(|i| pieces[*i].page == page && side(&pieces[*i]).is_none())
        .collect();
    // A bullet, a number or a title in line with what's before or after it on
    // other lines is from that, and so is the box that's around it.
    let line = |i: usize| pieces[i].pos.transform(pieces[i].ts).y.to_pt();
    let in_line =
        |i: usize, other: usize| pieces[other].page == page && (line(i) - line(other)).abs() < 0.5;
    let is_around = |i: usize, other: usize| {
        let (Some(rect), Some(of)) = (pieces[i].rect(), pieces[other].rect()) else {
            return false;
        };
        pieces[other].page == page && rect.y0 <= of.y0 && of.y1 <= rect.y1 && rect.x0 <= of.x0
    };
    if let Some(after) = after.filter(|i| is_apart(container, call, &pieces[*i], known.is_some())) {
        while let Some(&i) = all.last() {
            let is_known = known.is_some_and(|(_, last)| i <= last);
            if is_known || !(in_line(i, after) || is_around(i, after)) {
                break;
            }
            all.pop();
        }
    }
    if let Some(before) = before.filter(|i| is_apart(container, call, &pieces[*i], known.is_some()))
    {
        let is_known = |i: usize| known.is_some_and(|(first, _)| i >= first);
        let theirs = all
            .iter()
            .take_while(|i| !is_known(**i) && in_line(**i, before))
            .count();
        all.drain(..theirs);
    }
    *own = all;
    after.is_some_and(|i| pieces[i].page == page)
}

/// Whether `piece`, from the markup next to `call`, is in another block. A line
/// break in the source only tells when it's known where the call's own text is.
fn is_apart(container: &LinkedNode, call: &LinkedNode, piece: &Piece, is_known: bool) -> bool {
    let Some(from) = piece.from else { return false };
    let is_after = from >= call.offset();
    container.children().any(|kid| {
        let range = kid.range();
        let is_between = if is_after {
            range.start >= call.range().end && range.end <= from
        } else {
            range.start > from && range.end <= call.offset()
        };
        match kid.kind() {
            SyntaxKind::Parbreak => is_between,
            SyntaxKind::Space => is_between && is_known && kid.leaf_text().contains('\n'),
            SyntaxKind::Heading
            | SyntaxKind::ListItem
            | SyntaxKind::EnumItem
            | SyntaxKind::TermItem => range.contains(&from),
            _ => false,
        }
    })
}

// ---------------------------------------------------------------------------
// Cutting it out.

fn cut(pieces: &[Piece], own: &[usize], edges: &[f64], request: &Request) -> Option<Fragment> {
    let first = &pieces[*own.first()?];
    let on_page: Vec<&Piece> = own
        .iter()
        .map(|i| &pieces[*i])
        .filter(|p| p.page == first.page || request.inline)
        .collect();

    // Its lines: the pieces in each, and its bounds and baseline.
    let mut lines: Vec<Line> = Vec::new();
    for piece in on_page.iter().copied() {
        let Some(rect) = piece.rect() else { continue };
        let y = match piece.item {
            FrameItem::Text(run) => Some((piece.pos.transform(piece.ts).y.to_pt(), run.size)),
            _ => None,
        };
        // It goes on on the next line when it's a line down and as far left as
        // where it started. A fraction's lower half is less far down, and a
        // matrix's rows are to the right of its parenthesis.
        let wraps = |line: &Line| {
            let down = y.is_some_and(|(y, size)| y > line.base() + 1.1 * size.to_pt());
            piece.page != line.page || (down && rect.x0 < line.rect.x0 + 1.0)
        };
        match lines.last_mut() {
            Some(line) if !(request.inline && wraps(line)) => {
                line.rect = line.rect.union(rect);
                line.pieces.push(piece);
                line.ys.extend(y.map(|(y, _)| y));
            }
            _ => lines.push(Line {
                page: piece.page,
                pieces: vec![piece],
                rect,
                baseline: match lines.is_empty() {
                    true => edges.iter().copied().find(|y| *y > rect.y0 + 0.01),
                    false => None,
                },
                ys: y.iter().map(|(y, _)| *y).collect(),
            }),
        }
    }
    let line = lines.first()?;
    let (base, mut area) = (line.base(), line.rect);
    // Put the lines after one another.
    let mut shifts = vec![(0.0, 0.0)];
    for line in &lines[1..] {
        let shift = (area.x1 + 3.0 - line.rect.x0, base - line.base());
        area = area.union(line.rect.shifted(shift));
        shifts.push(shift);
    }

    let mut text = String::new();
    let mut size: Option<f64> = None;
    let mut frame = Frame::soft(Size::new(
        Abs::pt(area.x1 - area.x0),
        Abs::pt(area.y1 - area.y0),
    ));
    for (i, (line, shift)) in lines.iter().zip(&shifts).enumerate() {
        if i > 0 {
            text.push(' ');
        }
        for piece in &line.pieces {
            if let FrameItem::Text(run) = piece.item {
                let pt = run.size.to_pt();
                size = Some(size.map_or(pt, |s| s.max(pt)));
                if text.len() < 400 {
                    text.push_str(piece.text(run));
                }
            }
            piece.draw(&mut frame, shift.0 - area.x0, shift.1 - area.y0);
        }
    }

    let baseline = base - area.y0;
    let hash = format!("{:032x}", typst::utils::hash128(&frame));
    let same = request.hash.as_deref() == Some(&hash);
    let (width, height) = (frame.width().to_pt(), frame.height().to_pt());
    let svg = (!same && !request.text).then(|| {
        let page = Page {
            frame,
            bleed: Sides::default(),
            fill: Smart::Custom(None),
            numbering: None,
            supplement: Content::empty(),
            number: 1,
        };
        let options = SvgOptions {
            render_bleed: false,
            pretty: false,
        };
        typst_svg::svg(&page, &options)
    });
    Some(Fragment {
        hash,
        svg,
        width,
        height,
        baseline,
        size,
        text,
        more: own.iter().any(|i| pieces[*i].page != first.page) && !request.inline,
    })
}

struct Line<'a, 'b> {
    page: usize,
    pieces: Vec<&'b Piece<'a>>,
    rect: Rect,
    /// Where its baseline is, when that's known.
    baseline: Option<f64>,
    /// The baselines of its text.
    ys: Vec<f64>,
}

impl Line<'_, '_> {
    /// Its baseline: that of most of its text, if it isn't known.
    fn base(&self) -> f64 {
        self.baseline.unwrap_or_else(|| {
            let near = |a: f64| self.ys.iter().filter(|b| (a - **b).abs() < 0.1).count();
            let most = self.ys.iter().copied().max_by_key(|y| near(*y));
            most.unwrap_or(self.rect.y1)
        })
    }
}

impl Piece<'_> {
    /// How far into its run its glyphs start.
    fn advance(&self, run: &TextItem) -> Abs {
        run.glyphs[..self.glyphs.start]
            .iter()
            .map(|g| g.x_advance.at(run.size))
            .sum()
    }

    fn text<'t>(&self, run: &'t TextItem) -> &'t str {
        let glyphs = &run.glyphs[self.glyphs.clone()];
        let start = glyphs.iter().map(|g| g.range().start).min();
        let end = glyphs.iter().map(|g| g.range().end).max();
        run.text
            .get(start.unwrap_or(0)..end.unwrap_or(0))
            .unwrap_or("")
    }

    /// Its run with only its glyphs, and where that goes.
    fn run(&self, run: &TextItem) -> (Point, TextItem) {
        let pos = self.pos + Point::with_x(self.advance(run));
        let glyphs = run.glyphs[self.glyphs.clone()].to_vec();
        (
            pos,
            TextItem {
                glyphs,
                ..run.clone()
            },
        )
    }

    /// Its visible bounds on the page; `None` when nothing is visible.
    fn rect(&self) -> Option<Rect> {
        let rect = match self.item {
            FrameItem::Text(run) => {
                let (pos, run) = self.run(run);
                let ink = run.bbox();
                let width = run.width();
                let (top, bottom) =
                    if ink.max.y.to_pt().is_finite() && ink.min.y.to_pt().is_finite() {
                        (ink.min.y.min(ink.max.y), ink.min.y.max(ink.max.y))
                    } else {
                        (Abs::zero(), Abs::zero()) // only spaces
                    };
                let left = Abs::zero().min(ink.min.x);
                let right = width.max(if ink.max.x.to_pt().is_finite() {
                    ink.max.x
                } else {
                    width
                });
                Rect::new(
                    self.ts,
                    pos + Point::new(left, top),
                    Size::new(right - left, bottom - top),
                )
            }
            FrameItem::Shape(shape, _) => {
                let bounds = shape.bbox(true);
                Rect::new(self.ts, self.pos + bounds.min, bounds.size())
            }
            FrameItem::Image(_, size, _) => Rect::new(self.ts, self.pos, *size),
            _ => return None,
        };
        match self.clip {
            Some(clip) => clip.intersect(rect),
            None => Some(rect),
        }
    }

    /// Draws it in `frame`, moved by `dx`, `dy` points from its place on the page.
    fn draw(&self, frame: &mut Frame, dx: f64, dy: f64) {
        let (pos, item) = match self.item {
            FrameItem::Text(run) if self.glyphs.len() < run.glyphs.len() => {
                let (pos, run) = self.run(run);
                (pos, FrameItem::Text(run))
            }
            item => (self.pos, item.clone()),
        };
        let shift = Point::new(Abs::pt(dx), Abs::pt(dy));
        let ts = self.ts;
        let moved = Transform::translate(ts.tx, ts.ty);
        let (pos, item) = if ts == moved {
            (pos + Point::new(ts.tx, ts.ty) + shift, item)
        } else {
            let mut inner = Frame::soft(frame.size());
            inner.push(pos, item);
            let group = GroupItem {
                transform: ts,
                ..GroupItem::new(inner)
            };
            (shift, FrameItem::Group(group))
        };
        let Some(clip) = self.clip.filter(|c| !self.is_within(*c)) else {
            frame.push(pos, item);
            return;
        };
        let corner = Point::new(Abs::pt(clip.x0), Abs::pt(clip.y0)) + shift;
        let size = Size::new(Abs::pt(clip.x1 - clip.x0), Abs::pt(clip.y1 - clip.y0));
        let mut inner = Frame::soft(size);
        inner.push(pos - corner, item);
        let group = GroupItem {
            clip: Some(Curve::rect(size)),
            ..GroupItem::new(inner)
        };
        frame.push(corner, FrameItem::Group(group));
    }

    fn is_within(&self, clip: Rect) -> bool {
        let unclipped = Piece {
            clip: None,
            glyphs: self.glyphs.clone(),
            ..*self
        };
        unclipped.rect().is_none_or(|r| {
            r.x0 >= clip.x0 - 0.01
                && r.y0 >= clip.y0 - 0.01
                && r.x1 <= clip.x1 + 0.01
                && r.y1 <= clip.y1 + 0.01
        })
    }
}
