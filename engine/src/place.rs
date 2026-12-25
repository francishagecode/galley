//! Where on the pages the text around a place in a file is, for scrolling the preview
//! along with the text.

use std::collections::HashMap;

use serde::Serialize;
use typst::layout::{Frame, FrameItem, Point, Transform};
use typst::syntax::{LinkedNode, Side, Source, Span, SyntaxKind};
use typst_layout::PagedDocument;

/// A place in a file, and where that is in the document.
#[derive(Debug, Serialize)]
pub struct Place {
    offset_utf16: usize,
    /// 0-based page index.
    pub page: usize,
    /// In points from the page's top left; `y` is the text's baseline.
    pub x: f64,
    pub y: f64,
    size: f64,
}

// How many pieces of text to look for in each direction, as not everything that's written
// gets on a page, and how far to go for them.
const PIECES: usize = 12;
const LEAVES: usize = 2000;

/// The nearest text to `cursor` that's on a page: what's there or before it, and what's
/// after it, as far as there is any.
pub fn around(doc: &PagedDocument, source: &Source, cursor: usize) -> Vec<Place> {
    let root = LinkedNode::new(source.root());
    let Some(here) = root
        .leaf_at(cursor, Side::After)
        .or_else(|| root.leaf_at(cursor, Side::Before))
    else {
        return vec![];
    };
    let before = std::iter::successors(Some(here.clone()), LinkedNode::prev_leaf);
    let after = std::iter::successors(here.next_leaf(), LinkedNode::next_leaf);
    let before: Vec<_> = before.take(LEAVES).filter(is_text).take(PIECES).collect();
    let after: Vec<_> = after.take(LEAVES).filter(is_text).take(PIECES).collect();

    // What to look for in each piece: the cursor in the one it's in, else the start.
    let within = |node: &LinkedNode| match node.range().contains(&cursor) {
        true => cursor - node.offset(),
        false => 0,
    };
    let wanted: HashMap<Span, usize> = before
        .iter()
        .chain(&after)
        .map(|node| (node.span(), within(node)))
        .collect();
    let mut found = HashMap::new();
    for (page, p) in doc.pages().iter().enumerate() {
        let mut on_page = HashMap::new();
        find(&p.frame, Transform::identity(), &wanted, &mut on_page);
        for (span, glyph) in on_page {
            // A piece that goes on to the next page may have the cursor there.
            let last = found.entry(span).or_insert((page, glyph));
            if page == last.0 + 1 && glyph.offset > last.1.offset {
                *last = (page, glyph);
            }
        }
    }

    let place = |node: &LinkedNode| {
        let (page, glyph) = found.get(&node.span())?;
        Some(Place {
            offset_utf16: source.lines().byte_to_utf16(node.offset() + within(node))?,
            page: *page,
            x: glyph.point.x.to_pt(),
            y: glyph.point.y.to_pt(),
            size: glyph.size,
        })
    };
    let before = before.iter().find_map(place);
    before
        .into_iter()
        .chain(after.iter().find_map(place))
        .collect()
}

/// Text that's where it was written. A heading is in the outline as well.
fn is_text(node: &LinkedNode) -> bool {
    let is_heading = |node: &LinkedNode| node.kind() == SyntaxKind::Heading;
    node.kind() == SyntaxKind::Text
        && !std::iter::successors(Some(node), |node| node.parent()).any(is_heading)
}

#[derive(Clone, Copy)]
struct Glyph {
    offset: usize,
    point: Point,
    size: f64,
}

/// Finds the last glyph at or before the wanted offset in each of the `wanted` pieces.
fn find(
    frame: &Frame,
    ts: Transform,
    wanted: &HashMap<Span, usize>,
    found: &mut HashMap<Span, Glyph>,
) {
    for (pos, item) in frame.items() {
        match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                find(&group.frame, ts, wanted, found);
            }
            FrameItem::Text(text) => {
                let mut x = pos.x;
                let mut piece = (Span::detached(), None);
                for glyph in &text.glyphs {
                    let (span, offset) = (glyph.span.0, usize::from(glyph.span.1));
                    if piece.0 != span {
                        piece = (span, wanted.get(&span));
                    }
                    if piece.1.is_some_and(|within| offset <= *within)
                        && found.get(&span).is_none_or(|it| offset > it.offset)
                    {
                        let point = Point::new(x, pos.y).transform(ts);
                        let size = text.size.to_pt();
                        found.insert(
                            span,
                            Glyph {
                                offset,
                                point,
                                size,
                            },
                        );
                    }
                    x += glyph.x_advance.at(text.size);
                }
            }
            _ => {}
        }
    }
}
