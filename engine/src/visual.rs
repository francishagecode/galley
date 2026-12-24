//! Hands-on editing in the preview. The preview asks where a page's images and
//! blocks of text are and which source they came from; dragging, resizing or
//! dropping an image there then becomes an edit of that source, which the
//! frontend applies in the editor like typing (so it can be undone, and it's
//! saved the same way). The Typst source stays the only record of the layout.
//!
//! Positions in and out are UTF-16 offsets, as the editor counts them, and
//! points from a page's top left.

use std::collections::HashMap;
use std::ops::Range;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use typst::layout::{Abs, Frame, FrameItem, Point, Size, Transform};
use typst::syntax::ast::{self, Unit};
use typst::syntax::{FileId, LinkedNode, Side, Source, Span, SyntaxKind, SyntaxNode, VirtualRoot};
use typst::World;
use typst_layout::PagedDocument;

use crate::typst_world::{untitled_id, EditorWorld};

// ---------------------------------------------------------------------------
// Requests and results.

#[derive(Serialize)]
pub struct PageLayout {
    /// Where the document's own text is on the page (x, y, width, height):
    /// roughly the page's body, inside its margins. `None` with no text.
    body: Option<[f64; 4]>,
    images: Vec<ImageInfo>,
    /// Paragraphs, headings and other blocks, top to bottom: the places
    /// something dropped on the page can go before or after.
    blocks: Vec<BlockInfo>,
}

#[derive(Serialize)]
pub struct ImageInfo {
    /// Its visible part: x, y, width, height.
    rect: [f64; 4],
    /// The file its call is in; `None` for the untitled document (see
    /// `untitled`) and for images that aren't the project's (a package's).
    path: Option<String>,
    untitled: bool,
    /// Where its call is in that file; `None` when it isn't the project's.
    from: Option<u32>,
    to: Option<u32>,
    /// How it's laid out: "inline", "figure", "float" (placed at the top or
    /// bottom of the page), "free" (placed at an offset), "page" (a page of
    /// its own), "background" (a page's background or foreground), or "other"
    /// when it isn't made by an `image` call.
    style: &'static str,
    /// It's the project's own image call rather than one inside a function,
    /// show rule or package, so editing it changes only this image.
    editable: bool,
    /// It can be dragged: by its offset when placed freely, otherwise to
    /// another place in the text.
    movable: bool,
    /// It can change `style`.
    restylable: bool,
    /// Its `width` argument as written.
    width: Option<String>,
    /// The image file, when the call names it with a string.
    src: Option<String>,
}

#[derive(Serialize)]
pub struct BlockInfo {
    path: Option<String>,
    untitled: bool,
    /// Where to insert something before it and after it.
    before: u32,
    after: u32,
    /// The markup it belongs to, which an insertion next to it stays within.
    container: [u32; 2],
    /// Its lines on the page: left, top, right, bottom.
    rects: Vec<[f64; 4]>,
}

#[derive(Serialize)]
pub struct Placement {
    page: usize,
    rect: [f64; 4],
    path: Option<String>,
    from: u32,
}

/// An image call: the file it's in (`None` for the untitled document) and
/// where it starts.
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub path: Option<String>,
    pub from: u32,
}

#[derive(Serialize)]
pub struct Edit {
    path: Option<String>,
    from: u32,
    to: u32,
    insert: String,
    /// The text being replaced, so the editor can tell if it changed since.
    expect: String,
}

#[derive(Serialize, Default)]
pub struct EditResult {
    edits: Vec<Edit>,
    /// Where the edited image's call is once the edits are made.
    select: Option<Target>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ImageOp {
    /// Scale it by `scale`; `width_pt` and `height_pt` are its new size, for
    /// sizes that can't simply be scaled. With no size set yet, the width
    /// becomes a percentage of `body_width_pt` when that's given.
    Resize {
        scale: f64,
        width_pt: f64,
        height_pt: f64,
        body_width_pt: Option<f64>,
    },
    /// Move a freely placed image by this much.
    Move {
        dx: f64,
        dy: f64,
    },
    /// Lay it out another way. `dx`/`dy` place a "free" image (from the
    /// top left of its container); `align` ("top" or "bottom") puts a "float".
    Restyle {
        style: String,
        #[serde(default)]
        dx: f64,
        #[serde(default)]
        dy: f64,
        align: Option<String>,
    },
    Remove,
    /// Move it to `offset` in `path`, within `container` (from a block's
    /// `before` or `after`).
    Relocate {
        path: Option<String>,
        offset: u32,
        container: [u32; 2],
    },
}

// ---------------------------------------------------------------------------
// Reading pages.

/// The images and blocks on page `page` of the last compiled document.
pub fn page_layout(
    world: &EditorWorld,
    doc: &PagedDocument,
    page: usize,
) -> Result<PageLayout, String> {
    let page = doc
        .pages()
        .get(page)
        .ok_or_else(|| format!("page {page} out of range"))?;
    let marks = page_marks(&page.frame, true);

    let mut images = Vec::new();
    let mut blocks: Vec<(FileId, usize, BlockInfo, Vec<Rect>)> = Vec::new();
    let mut block_index: HashMap<(FileId, usize), usize> = HashMap::new();

    for mark in marks {
        let (span, rect) = match mark {
            Mark::Image(span, rect) => {
                images.push(image_info(world, span, rect));
                (span, rect)
            }
            Mark::Text(span, rect) => (span, rect),
        };
        let Some((id, source)) = project_source(world, span) else {
            continue;
        };
        let Some(node) = source.find(span) else {
            continue;
        };
        let Some(block) = flow_block(&node) else {
            continue;
        };
        let key = (id, block.range.start);
        let i = *block_index.entry(key).or_insert_with(|| {
            blocks.push((
                id,
                block.range.start,
                BlockInfo {
                    path: file_path(world, id),
                    untitled: id == untitled_id(),
                    before: utf16(&source, block.range.start),
                    after: utf16(&source, block.range.end),
                    container: [
                        utf16(&source, block.container.start),
                        utf16(&source, block.container.end),
                    ],
                    rects: Vec::new(),
                },
                Vec::new(),
            ));
            blocks.len() - 1
        });
        blocks[i].3.push(rect);
    }

    let mut blocks: Vec<BlockInfo> = blocks
        .into_iter()
        .map(|(_, _, mut info, rects)| {
            info.rects = merge_lines(rects).into_iter().map(Rect::edges).collect();
            info
        })
        .collect();
    blocks.sort_by(|a, b| {
        let (a, b) = (a.rects[0], b.rects[0]);
        a[1].total_cmp(&b[1]).then(a[0].total_cmp(&b[0]))
    });
    // Where the document's text runs. Its left edge is the left margin; the
    // right one is likely as wide.
    let page_width = page.frame.width().to_pt();
    let body = blocks
        .iter()
        .flat_map(|b| &b.rects)
        .map(|r| Rect {
            x0: r[0],
            y0: r[1],
            x1: r[2],
            y1: r[3],
        })
        .reduce(Rect::union)
        .map(|r| Rect {
            x1: r.x1.max(page_width - r.x0),
            ..r
        });

    Ok(PageLayout {
        body: body.map(Rect::xywh),
        images,
        blocks,
    })
}

/// Where the image whose call starts at `target` is in the document.
pub fn find_image(world: &EditorWorld, doc: &PagedDocument, target: &Target) -> Option<Placement> {
    let id = target_id(world, target.path.as_deref()).ok()?;
    all_images(doc).into_iter().find_map(|(page, span, rect)| {
        if span.id() != Some(id) {
            return None;
        }
        let source = world.source(id).ok()?;
        let call = call_at_span(&source, span)?;
        (utf16(&source, call.offset()) == target.from).then(|| Placement {
            page,
            rect: rect.xywh(),
            path: target.path.clone(),
            from: target.from,
        })
    })
}

/// Everywhere the image file `file` appears in the document.
pub fn asset_uses(world: &EditorWorld, doc: &PagedDocument, file: &str) -> Vec<Placement> {
    let file = normalize(Path::new(file));
    all_images(doc)
        .into_iter()
        .filter_map(|(page, span, rect)| {
            let (id, source) = project_source(world, span)?;
            let call = call_at_span(&source, span)?;
            let src = image_src(world, id, &call)?;
            (normalize(Path::new(&src)) == file).then(|| Placement {
                page,
                rect: rect.xywh(),
                path: file_path(world, id),
                from: utf16(&source, call.offset()),
            })
        })
        .collect()
}

fn image_info(world: &EditorWorld, span: Span, rect: Rect) -> ImageInfo {
    let mut info = ImageInfo {
        rect: rect.xywh(),
        path: None,
        untitled: false,
        from: None,
        to: None,
        style: "other",
        editable: false,
        movable: false,
        restylable: false,
        width: None,
        src: None,
    };
    let Some((id, source)) = project_source(world, span) else {
        return info;
    };
    let Some(call) = call_at_span(&source, span) else {
        return info;
    };
    info.path = file_path(world, id);
    info.untitled = id == untitled_id();
    info.from = Some(utf16(&source, call.offset()));
    info.to = Some(utf16(&source, call.range().end));
    let chain = Chain::new(call.clone());
    info.style = chain.style;
    info.width = args_of(&call)
        .and_then(|args| named_arg(&args, "width"))
        .map(|(_, value)| node_text(&value));
    info.src = image_src(world, id, &call);
    info.editable = chain.style != "other" && !inside(&call, DEFINITIONS);
    let block = chain.block();
    let in_flow = embedded_range(&block).is_some() && block.parent().is_some_and(is_flow);
    info.movable = info.editable
        && match chain.style {
            "free" => true,
            "background" | "other" => false,
            _ => in_flow,
        };
    info.restylable = info.editable && in_flow && chain.style != "background";
    info
}

// ---------------------------------------------------------------------------
// Editing.

/// Inserts `text`, a block of markup, at `offset` (a block's `before` or
/// `after`) in `path`, with blank lines around it. With `select_at` (a UTF-16
/// offset in `text`), the result selects that spot of what was inserted.
pub fn insert_block(
    world: &EditorWorld,
    path: Option<&str>,
    offset: u32,
    container: [u32; 2],
    text: &str,
    select_at: Option<u32>,
) -> Result<EditResult, String> {
    let id = target_id(world, path)?;
    let source = world.source(id).map_err(|e| e.to_string())?;
    let (offset, container) = byte_place(&source, offset, container)?;
    let (range, insert, at) = block_insertion(source.text(), container, offset, text);
    let select = select_at.map(|s| Select::InChange(0, at + utf16_to_byte_in(text, s)));
    Ok(finish(
        world,
        vec![Change {
            id,
            source,
            range,
            insert,
        }],
        select,
    ))
}

/// Edits the image call at `target`.
pub fn edit_image(world: &EditorWorld, target: &Target, op: ImageOp) -> Result<EditResult, String> {
    const GONE: &str = "That image isn't where it was in the source any more. Try again.";
    let id = target_id(world, target.path.as_deref())?;
    let source = world.source(id).map_err(|e| e.to_string())?;
    let byte = source
        .lines()
        .utf16_to_byte(target.from as usize)
        .ok_or(GONE)?;
    let root = LinkedNode::new(source.root());
    let call = call_at(&root, byte).ok_or(GONE)?;
    let chain = Chain::new(call.clone());
    if chain.style == "other" {
        return Err(GONE.into());
    }
    if inside(&call, DEFINITIONS) {
        return Err(
            "This image is made inside a function or show rule, so changing it \
                    would change every image it makes. Edit it in the source."
                .into(),
        );
    }
    let unit = preferred_unit(&source);
    let text = source.text();
    let mut changes: Vec<(Range<usize>, String)> = Vec::new();
    let mut select = Some(Select::Original(id, utf16(&source, call.offset())));

    match op {
        ImageOp::Resize {
            scale,
            width_pt,
            height_pt,
            body_width_pt,
        } => {
            if !(scale.is_finite() && scale > 0.0) {
                return Err("That's not a size an image can have.".into());
            }
            let args = args_of(&call).ok_or(GONE)?;
            let width = named_arg(&args, "width");
            let height = named_arg(&args, "height");
            match (&width, &height) {
                (Some((_, w)), height) => {
                    let new = scaled_len(w, scale).unwrap_or_else(|| fmt_abs(width_pt, unit));
                    changes.push((w.range(), new));
                    if let Some((_, h)) = height {
                        if let Some(new) = scaled_len(h, scale) {
                            changes.push((h.range(), new));
                        }
                    }
                }
                (None, Some((_, h))) => {
                    let new = scaled_len(h, scale).unwrap_or_else(|| fmt_abs(height_pt, unit));
                    changes.push((h.range(), new));
                }
                (None, None) => {
                    let value = match body_width_pt {
                        Some(body) if body > 0.0 => {
                            fmt_len((width_pt / body * 100.0).clamp(1.0, 100.0), Unit::Percent)
                        }
                        _ => fmt_abs(width_pt, unit),
                    };
                    changes.extend(insert_args(&call, &[("width", value)]));
                }
            }
        }

        ImageOp::Move { dx, dy } => {
            let place = chain
                .wrapper("place")
                .ok_or("Only freely placed images can be dragged anywhere.")?;
            let args = args_of(&place).ok_or(GONE)?;
            let mut missing = Vec::new();
            for (name, delta) in [("dx", dx), ("dy", dy)] {
                if !delta.is_finite() || delta.abs() < 0.01 {
                    continue;
                }
                match named_arg(&args, name) {
                    Some((_, value)) => {
                        changes.push((value.range(), shifted_len(&value, delta, unit)))
                    }
                    None => missing.push((name, fmt_abs(delta, unit))),
                }
            }
            changes.extend(insert_args(&place, &missing));
        }

        ImageOp::Restyle {
            style,
            dx,
            dy,
            align,
        } => {
            let block = chain.block();
            let range = embedded_range(&block)
                .filter(|_| block.parent().is_some_and(is_flow))
                .ok_or("Only images in the document's text can be laid out another way.")?;
            // The image call itself, sized for the new layout.
            let mut img_changes = Vec::new();
            if style == "page" {
                img_changes = set_args(
                    &call,
                    &[
                        ("width", "100%".into()),
                        ("height", "100%".into()),
                        ("fit", "\"cover\"".into()),
                    ],
                );
            } else if chain.style == "page" {
                let args = args_of(&call).ok_or(GONE)?;
                for name in ["height", "fit"] {
                    if let Some((named, _)) = named_arg(&args, name) {
                        img_changes.push(remove_arg(&args, &named));
                    }
                }
            }
            let image = apply_local(text, call.range(), &img_changes);
            let figure = chain.wrapper("figure");
            // A figure keeps its caption when it floats or moves freely.
            let (inner, image_at) = match (&figure, style.as_str()) {
                (Some(figure), "figure" | "float" | "free") => (
                    apply_local(text, figure.range(), &img_changes),
                    call.offset() - figure.offset(),
                ),
                _ => (image.clone(), 0),
            };
            let (prefix, body, suffix) = match style.as_str() {
                "inline" => ("#".to_string(), image, ""),
                "figure" if figure.is_some() => ("#".to_string(), inner, ""),
                "figure" => ("#figure(".to_string(), image, ", caption: [Caption])"),
                "float" => {
                    let align = if align.as_deref() == Some("bottom") {
                        "bottom"
                    } else {
                        "top"
                    };
                    (
                        format!("#place({align}, float: true, clearance: 1em, "),
                        inner,
                        ")",
                    )
                }
                "free" => (
                    format!(
                        "#place(top + left, dx: {}, dy: {}, ",
                        fmt_abs(dx, unit),
                        fmt_abs(dy, unit)
                    ),
                    inner,
                    ")",
                ),
                "page" => (
                    "#page(margin: 0pt, header: none, footer: none, ".to_string(),
                    image,
                    ")",
                ),
                other => return Err(format!("unknown layout: {other}")),
            };
            let at = prefix.len() + image_at;
            changes.push((range, format!("{prefix}{body}{suffix}")));
            select = Some(Select::InChange(0, at));
        }

        ImageOp::Remove => {
            let block = chain.block();
            let range = embedded_range(&block)
                .ok_or("This image is part of a larger expression; remove it in the source.")?;
            let container = block.parent().ok_or(GONE)?.range();
            changes.push(block_removal(text, container, range));
            select = None;
        }

        ImageOp::Relocate {
            path,
            offset,
            container,
        } => {
            let block = chain.block();
            let range = embedded_range(&block)
                .filter(|_| block.parent().is_some_and(is_flow))
                .ok_or("This image can't be moved by dragging; move it in the source.")?;
            let removal = block_removal(text, block.parent().ok_or(GONE)?.range(), range.clone());
            let dest_id = target_id(world, path.as_deref())?;
            let dest = if dest_id == id {
                source.clone()
            } else {
                world.source(dest_id).map_err(|e| e.to_string())?
            };
            let (offset, container) = byte_place(&dest, offset, container)?;
            if dest_id == id && offset >= removal.0.start && offset <= removal.0.end {
                // Dropped where it already is.
                return Ok(EditResult {
                    edits: Vec::new(),
                    select: Some(target.clone()),
                });
            }
            let (ins_range, insert, at) =
                block_insertion(dest.text(), container, offset, &text[range.clone()]);
            let at = at + (call.offset() - range.start);
            let changes = vec![
                Change {
                    id,
                    source: source.clone(),
                    range: removal.0,
                    insert: removal.1,
                },
                Change {
                    id: dest_id,
                    source: dest,
                    range: ins_range,
                    insert,
                },
            ];
            return Ok(finish(world, changes, Some(Select::InChange(1, at))));
        }
    }

    let changes = changes
        .into_iter()
        .map(|(range, insert)| Change {
            id,
            source: source.clone(),
            range,
            insert,
        })
        .collect();
    Ok(finish(world, changes, select))
}

/// An edit to make, in bytes of the source as last compiled.
struct Change {
    id: FileId,
    source: Source,
    range: Range<usize>,
    insert: String,
}

/// Which image call to select once the edits are made.
enum Select {
    /// The one starting here (UTF-16) in the file as it was.
    Original(FileId, u32),
    /// The one starting at this byte of the `n`th change's inserted text.
    InChange(usize, usize),
}

fn finish(world: &EditorWorld, changes: Vec<Change>, select: Option<Select>) -> EditResult {
    let len16 = |s: &str| s.encode_utf16().count() as i64;
    let edits: Vec<Edit> = changes
        .iter()
        .map(|c| Edit {
            path: file_path(world, c.id),
            from: utf16(&c.source, c.range.start),
            to: utf16(&c.source, c.range.end),
            insert: c.insert.clone(),
            expect: c.source.text()[c.range.clone()].to_string(),
        })
        .collect();
    let select = select.map(|select| {
        let (id, pos, extra, own) = match select {
            Select::Original(id, pos) => (id, i64::from(pos), 0, None),
            Select::InChange(i, byte) => {
                let c = &changes[i];
                (
                    c.id,
                    edits[i].from as i64,
                    len16(&c.insert[..byte.min(c.insert.len())]),
                    Some(i),
                )
            }
        };
        // Edits before it in the same file move it along.
        let shift: i64 = changes
            .iter()
            .zip(&edits)
            .enumerate()
            .filter(|(j, (c, e))| c.id == id && Some(*j) != own && i64::from(e.to) <= pos)
            .map(|(_, (_, e))| len16(&e.insert) - i64::from(e.to - e.from))
            .sum();
        Target {
            path: file_path(world, id),
            from: (pos + shift + extra).max(0) as u32,
        }
    });
    EditResult { edits, select }
}

/// Where to insert `block` at `offset` (a block boundary) within `container`:
/// the range to replace, its replacement, and where `block` starts in it.
/// Keeps a blank line on either side, so it's a paragraph of its own.
fn block_insertion(
    text: &str,
    container: Range<usize>,
    offset: usize,
    block: &str,
) -> (Range<usize>, String, usize) {
    let bytes = text.as_bytes();
    let is_ws = |b: u8| matches!(b, b' ' | b'\t' | b'\r' | b'\n');
    let mut a = offset;
    while a > container.start && is_ws(bytes[a - 1]) {
        a -= 1;
    }
    let mut b = offset;
    while b < container.end && is_ws(bytes[b]) {
        b += 1;
    }
    let newlines_before = text[a..offset].matches('\n').count();
    let newlines_after = text[offset..b].matches('\n').count();
    let indent = line_indent(text, offset);
    let is_root = container.start == 0 && container.end == text.len();

    let mut insert = String::new();
    if a > container.start && newlines_before < 2 {
        insert.push_str(&"\n".repeat(2 - newlines_before));
        insert.push_str(indent);
    }
    let at = insert.len();
    insert.push_str(block);
    if b < container.end {
        if newlines_after < 2 {
            insert.push_str(&"\n".repeat(2 - newlines_after));
            if newlines_after == 0 {
                insert.push_str(indent);
            }
        }
    } else if is_root && newlines_after == 0 {
        insert.push('\n');
    }
    (offset..offset, insert, at)
}

/// What to delete to take the block at `range` out of `container`: on lines
/// of its own, the lines and the blank lines after them, so the paragraphs
/// around it close up; inside a paragraph, just itself.
fn block_removal(
    text: &str,
    container: Range<usize>,
    range: Range<usize>,
) -> (Range<usize>, String) {
    let bytes = text.as_bytes();
    let is_ws = |b: u8| matches!(b, b' ' | b'\t' | b'\r' | b'\n');
    let mut start = range.start;
    while start > container.start && matches!(bytes[start - 1], b' ' | b'\t') {
        start -= 1;
    }
    let mut end = range.end;
    while end < container.end && matches!(bytes[end], b' ' | b'\t' | b'\r') {
        end += 1;
    }
    let own_line = (start == container.start || bytes[start - 1] == b'\n')
        && (end == container.end || bytes[end] == b'\n');
    if !own_line {
        return (range, String::new());
    }
    let mut after = end;
    let mut line_start = end;
    while after < container.end && is_ws(bytes[after]) {
        if bytes[after] == b'\n' {
            line_start = after + 1;
        }
        after += 1;
    }
    if after < container.end {
        // Keep the next line's indentation.
        return (start..line_start, String::new());
    }
    // Nothing follows: take the space before it instead.
    let mut before = start;
    while before > container.start && is_ws(bytes[before - 1]) {
        before -= 1;
    }
    let is_root = container.start == 0 && container.end == text.len();
    let keep = if is_root && before > container.start {
        "\n"
    } else {
        ""
    };
    (before..after, keep.into())
}

/// The spaces and tabs the line holding `offset` starts with.
fn line_indent(text: &str, offset: usize) -> &str {
    let start = text[..offset].rfind('\n').map_or(0, |i| i + 1);
    let rest = &text[start..];
    let len = rest.len() - rest.trim_start_matches([' ', '\t']).len();
    &rest[..len.min(offset - start)]
}

/// `text[range]` with `changes` (within `range`) made.
fn apply_local(text: &str, range: Range<usize>, changes: &[(Range<usize>, String)]) -> String {
    let mut changes: Vec<_> = changes
        .iter()
        .filter(|(r, _)| r.start >= range.start && r.end <= range.end)
        .collect();
    changes.sort_by_key(|(r, _)| std::cmp::Reverse((r.start, r.end)));
    let mut out = text[range.clone()].to_string();
    for (r, insert) in changes {
        out.replace_range(r.start - range.start..r.end - range.start, insert);
    }
    out
}

// ---------------------------------------------------------------------------
// Syntax.

/// Calls an image can be wrapped in and still be one image on the page:
/// these say how it's laid out.
const WRAPPERS: &[&str] = &["figure", "place", "align", "box", "block", "page", "pad"];

/// Where content is defined rather than used: changing an image here changes
/// every one it makes.
const DEFINITIONS: &[SyntaxKind] = &[
    SyntaxKind::Closure,
    SyntaxKind::LetBinding,
    SyntaxKind::ShowRule,
];

/// Where text isn't part of the document's flow (a template, a header set by
/// a set rule), so nothing should be inserted next to it.
const NOT_FLOW: &[SyntaxKind] = &[
    SyntaxKind::Closure,
    SyntaxKind::LetBinding,
    SyntaxKind::ShowRule,
    SyntaxKind::SetRule,
];

/// An image call and the calls laying it out.
struct Chain<'a> {
    call: LinkedNode<'a>,
    /// Innermost first.
    wrappers: Vec<(&'a str, LinkedNode<'a>)>,
    style: &'static str,
}

impl<'a> Chain<'a> {
    fn new(call: LinkedNode<'a>) -> Self {
        let mut wrappers = Vec::new();
        let mut cur = call.clone();
        while let Some(outer) = wrapper(&cur) {
            match callee_name(&outer) {
                Some(name) if WRAPPERS.contains(&name) => {
                    wrappers.push((name, outer.clone()));
                    cur = outer;
                }
                _ => break,
            }
        }
        let has = |name: &str| wrappers.iter().any(|(n, _)| *n == name);
        let named_as = call
            .parent()
            .filter(|p| p.kind() == SyntaxKind::Named)
            .and_then(|named| named.children().next())
            .map(|ident| ident.leaf_text().clone());
        let style = if callee_name(&call) != Some("image") {
            "other"
        } else if matches!(named_as.as_deref(), Some("background" | "foreground")) {
            "background"
        } else if has("page") {
            "page"
        } else if let Some((_, place)) = wrappers.iter().find(|(n, _)| *n == "place") {
            let float = args_of(place)
                .and_then(|args| named_arg(&args, "float"))
                .is_some_and(|(_, value)| value.leaf_text().as_str() == "true");
            if float {
                "float"
            } else {
                "free"
            }
        } else if has("figure") {
            "figure"
        } else {
            "inline"
        };
        Self {
            call,
            wrappers,
            style,
        }
    }

    /// The outermost call laying the image out (or the image call itself).
    fn block(&self) -> LinkedNode<'a> {
        self.wrappers
            .last()
            .map_or_else(|| self.call.clone(), |(_, w)| w.clone())
    }

    fn wrapper(&self, name: &str) -> Option<LinkedNode<'a>> {
        self.wrappers
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, w)| w.clone())
    }
}

/// The call `node` is the only content of: `figure(node)` or `align(center)[#node]`.
fn wrapper<'a>(node: &LinkedNode<'a>) -> Option<LinkedNode<'a>> {
    let parent = node.parent()?;
    let args = match parent.kind() {
        SyntaxKind::Args => parent.clone(),
        SyntaxKind::Markup => {
            let alone = parent.children().all(|c| {
                c.range() == node.range()
                    || matches!(c.kind(), SyntaxKind::Space | SyntaxKind::Hash)
            });
            let block = parent.parent()?;
            if !alone || block.kind() != SyntaxKind::ContentBlock {
                return None;
            }
            let args = block.parent()?;
            (args.kind() == SyntaxKind::Args).then(|| args.clone())?
        }
        _ => return None,
    };
    let call = args.parent()?;
    (call.kind() == SyntaxKind::FuncCall).then(|| call.clone())
}

fn callee_name<'a>(call: &LinkedNode<'a>) -> Option<&'a str> {
    match call.get().cast::<ast::FuncCall>()?.callee() {
        ast::Expr::Ident(ident) => Some(ident.as_str()),
        ast::Expr::FieldAccess(access) => Some(access.field().as_str()),
        _ => None,
    }
}

/// The function call at `span`: the node itself, or the call its arguments belong to.
fn call_at_span(source: &Source, span: Span) -> Option<LinkedNode<'_>> {
    let mut node = source.find(span)?;
    for _ in 0..3 {
        if node.kind() == SyntaxKind::FuncCall {
            return Some(node);
        }
        node = node.parent()?.clone();
    }
    None
}

/// The function call starting at byte `byte`.
fn call_at<'a>(root: &LinkedNode<'a>, byte: usize) -> Option<LinkedNode<'a>> {
    let mut node = root.leaf_at(byte, Side::After)?;
    while node.offset() == byte {
        if node.kind() == SyntaxKind::FuncCall {
            return Some(node);
        }
        node = node.parent()?.clone();
    }
    None
}

/// The range of `node` with the `#` before it, when it's an expression in markup.
fn embedded_range(node: &LinkedNode) -> Option<Range<usize>> {
    let parent = node.parent()?;
    if parent.kind() != SyntaxKind::Markup {
        return None;
    }
    let hash = parent.children().nth(node.index().checked_sub(1)?)?;
    (hash.kind() == SyntaxKind::Hash).then(|| hash.offset()..node.range().end)
}

/// Whether a markup node is a flow of paragraphs: a file, or a content block.
fn is_flow(markup: &LinkedNode) -> bool {
    markup.kind() == SyntaxKind::Markup
        && markup
            .parent()
            .is_none_or(|p| p.kind() == SyntaxKind::ContentBlock)
}

fn inside(node: &LinkedNode, kinds: &[SyntaxKind]) -> bool {
    let mut cur = node.parent();
    while let Some(parent) = cur {
        if kinds.contains(&parent.kind()) {
            return true;
        }
        cur = parent.parent();
    }
    false
}

struct FlowBlock {
    container: Range<usize>,
    range: Range<usize>,
}

/// The paragraph, heading or other block in the document's flow that `node` is part of.
fn flow_block(node: &LinkedNode) -> Option<FlowBlock> {
    if inside(node, NOT_FLOW) {
        return None;
    }
    let mut child = node.clone();
    loop {
        let parent = child.parent()?.clone();
        if is_flow(&parent) {
            let kids: Vec<LinkedNode> = parent.children().collect();
            let i = child.index();
            let block = markup_blocks(&kids).into_iter().find(|b| b.contains(&i))?;
            return Some(FlowBlock {
                container: parent.range(),
                range: kids[block.start].offset()..kids[block.end - 1].range().end,
            });
        }
        child = parent;
    }
}

/// Splits markup's children into blocks: runs of a paragraph between blank
/// lines, and headings, list items and expressions on lines of their own.
/// Each is a range of child indices.
fn markup_blocks(kids: &[LinkedNode]) -> Vec<Range<usize>> {
    let breaks_line = |i: usize| {
        kids.get(i).is_none_or(|k| {
            k.kind() == SyntaxKind::Parbreak
                || (k.kind() == SyntaxKind::Space && k.leaf_text().contains('\n'))
        })
    };
    let alone = |i: usize, len: usize| (i == 0 || breaks_line(i - 1)) && breaks_line(i + len);

    let mut blocks = Vec::new();
    let mut run: Option<Range<usize>> = None;
    let mut i = 0;
    while i < kids.len() {
        let len = match kids[i].kind() {
            SyntaxKind::Parbreak => {
                blocks.extend(run.take());
                i += 1;
                continue;
            }
            SyntaxKind::Space | SyntaxKind::LineComment | SyntaxKind::BlockComment => {
                i += 1;
                continue;
            }
            SyntaxKind::Heading
            | SyntaxKind::ListItem
            | SyntaxKind::EnumItem
            | SyntaxKind::TermItem => 1,
            SyntaxKind::Hash if alone(i, 2) => 2,
            SyntaxKind::Raw | SyntaxKind::Equation if alone(i, 1) => 1,
            _ => 0,
        };
        if len == 0 {
            run = Some(run.map_or(i..i + 1, |r| r.start..i + 1));
            i += 1;
        } else {
            blocks.extend(run.take());
            let end = (i + len).min(kids.len());
            blocks.push(i..end);
            i = end;
        }
    }
    blocks.extend(run);
    blocks
}

fn args_of<'a>(call: &LinkedNode<'a>) -> Option<LinkedNode<'a>> {
    call.children().find(|c| c.kind() == SyntaxKind::Args)
}

/// The named argument `name`: the pair, and its value.
fn named_arg<'a>(args: &LinkedNode<'a>, name: &str) -> Option<(LinkedNode<'a>, LinkedNode<'a>)> {
    args.children()
        .filter(|c| c.kind() == SyntaxKind::Named)
        .find_map(|named| {
            let mut parts = named.children().filter(|c| !c.kind().is_trivia());
            let ident = parts.next()?;
            if ident.leaf_text().as_str() != name {
                return None;
            }
            let value = parts.last()?;
            Some((named.clone(), value))
        })
}

fn first_positional<'a>(args: &LinkedNode<'a>) -> Option<LinkedNode<'a>> {
    args.children().find(|c| {
        !c.kind().is_trivia()
            && !matches!(
                c.kind(),
                SyntaxKind::LeftParen
                    | SyntaxKind::RightParen
                    | SyntaxKind::Comma
                    | SyntaxKind::Named
                    | SyntaxKind::Spread
            )
    })
}

/// Adds named arguments to `call` (none of which it has yet).
fn insert_args(call: &LinkedNode, pairs: &[(&str, String)]) -> Option<(Range<usize>, String)> {
    if pairs.is_empty() {
        return None;
    }
    let args = args_of(call)?;
    let list = pairs
        .iter()
        .map(|(name, value)| format!("{name}: {value}"))
        .collect::<Vec<_>>()
        .join(", ");
    let kids: Vec<LinkedNode> = args.children().collect();
    let Some(paren) = kids.iter().position(|c| c.kind() == SyntaxKind::RightParen) else {
        // Only trailing content: `place[...]`.
        return Some((args.offset()..args.offset(), format!("({list})")));
    };
    let last = kids[..paren].iter().rev().find(|c| !c.kind().is_trivia())?;
    let at = last.range().end;
    Some((
        at..at,
        match last.kind() {
            SyntaxKind::LeftParen => list,
            SyntaxKind::Comma => format!(" {list},"),
            _ => format!(", {list}"),
        },
    ))
}

/// Sets named arguments of `call`, replacing values it has and adding the rest.
fn set_args(call: &LinkedNode, pairs: &[(&str, String)]) -> Vec<(Range<usize>, String)> {
    let Some(args) = args_of(call) else {
        return Vec::new();
    };
    let mut changes = Vec::new();
    let mut missing = Vec::new();
    for (name, value) in pairs {
        match named_arg(&args, name) {
            Some((_, old)) => changes.push((old.range(), value.clone())),
            None => missing.push((*name, value.clone())),
        }
    }
    changes.extend(insert_args(call, &missing));
    changes
}

/// Removes the named argument `named` from `args`, with its comma.
fn remove_arg(args: &LinkedNode, named: &LinkedNode) -> (Range<usize>, String) {
    let kids: Vec<LinkedNode> = args.children().collect();
    let i = named.index();
    let prev = kids[..i].iter().rev().find(|c| !c.kind().is_trivia());
    let next = kids[i + 1..].iter().find(|c| !c.kind().is_trivia());
    match (prev, next) {
        (Some(p), _) if p.kind() == SyntaxKind::Comma => {
            (p.offset()..named.range().end, String::new())
        }
        (_, Some(n)) if n.kind() == SyntaxKind::Comma => {
            // The first argument: take the comma and the space after it.
            let end = kids[n.index() + 1..]
                .iter()
                .find(|c| c.kind() != SyntaxKind::Space)
                .map_or(n.range().end, |c| c.offset());
            (named.offset()..end, String::new())
        }
        _ => (named.range(), String::new()),
    }
}

fn node_text(node: &LinkedNode) -> String {
    node.get().full_text().to_string()
}

/// The image file an `image` call names, resolved like Typst does: from the
/// project's root when it starts with `/`, else from the calling file's folder.
fn image_src(world: &EditorWorld, id: FileId, call: &LinkedNode) -> Option<String> {
    if callee_name(call) != Some("image") {
        return None;
    }
    let first = first_positional(&args_of(call)?)?;
    let ast::Expr::Str(s) = first.get().cast::<ast::Expr>()? else {
        return None;
    };
    let s = s.get();
    let path = match s.strip_prefix('/') {
        Some(rest) => world.root().join(rest),
        None => match world.path_for_id(id) {
            Some(file) => file.parent()?.join(s.as_str()),
            None => world.root().join(s.as_str()),
        },
    };
    Some(normalize(&path).to_string_lossy().into_owned())
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Lengths.

/// The unit the file mostly writes lengths in (of cm, mm and in), for new ones.
fn preferred_unit(source: &Source) -> Unit {
    fn count(node: &SyntaxNode, counts: &mut [usize; 3]) {
        if let Some(numeric) = node.cast::<ast::Numeric>() {
            match numeric.get().1 {
                Unit::Cm => counts[0] += 1,
                Unit::Mm => counts[1] += 1,
                Unit::In => counts[2] += 1,
                _ => {}
            }
        }
        for child in node.children() {
            count(child, counts);
        }
    }
    if source.text().contains("us-letter") {
        return Unit::In;
    }
    let mut counts = [0; 3];
    count(source.root(), &mut counts);
    let (i, n) = counts
        .iter()
        .enumerate()
        .max_by_key(|(_, n)| **n)
        .expect("three counts");
    if *n == 0 {
        Unit::Cm
    } else {
        [Unit::Cm, Unit::Mm, Unit::In][i]
    }
}

fn is_absolute(unit: Unit) -> bool {
    matches!(unit, Unit::Pt | Unit::Mm | Unit::Cm | Unit::In)
}

fn from_pt(pt: f64, unit: Unit) -> f64 {
    match unit {
        Unit::Mm => pt / (72.0 / 25.4),
        Unit::Cm => pt / (72.0 / 2.54),
        Unit::In => pt / 72.0,
        _ => pt,
    }
}

fn fmt_len(value: f64, unit: Unit) -> String {
    let (decimals, suffix) = match unit {
        Unit::Pt => (1, "pt"),
        Unit::Mm => (1, "mm"),
        Unit::Cm => (2, "cm"),
        Unit::In => (2, "in"),
        Unit::Em => (2, "em"),
        Unit::Percent => (1, "%"),
        Unit::Fr => (2, "fr"),
        Unit::Deg => (1, "deg"),
        Unit::Rad => (3, "rad"),
    };
    let mut s = format!("{value:.decimals$}");
    if s.contains('.') {
        s = s.trim_end_matches('0').trim_end_matches('.').to_string();
    }
    if s == "-0" {
        s = "0".into();
    }
    s + suffix
}

/// `pt` points in `unit` (or centimeters, if `unit` isn't a length).
fn fmt_abs(pt: f64, unit: Unit) -> String {
    let unit = if is_absolute(unit) { unit } else { Unit::Cm };
    fmt_len(from_pt(pt, unit), unit)
}

/// A length literal times `scale`, in its own unit.
fn scaled_len(value: &LinkedNode, scale: f64) -> Option<String> {
    let (v, unit) = value.get().cast::<ast::Numeric>()?.get();
    matches!(
        unit,
        Unit::Pt | Unit::Mm | Unit::Cm | Unit::In | Unit::Em | Unit::Percent
    )
    .then(|| fmt_len(v * scale, unit))
}

/// A length expression plus `delta` points, as simply as it can be written.
fn shifted_len(value: &LinkedNode, delta: f64, unit: Unit) -> String {
    // `2cm` or `-2cm`.
    if let Some((v, u)) = signed_length(value) {
        return fmt_len(v + from_pt(delta, u), u);
    }
    // `50% + 1cm` or `50% - 1cm`: change the `1cm`.
    if let Some(binary) = value.get().cast::<ast::Binary>() {
        let sign = match binary.op() {
            ast::BinOp::Add => Some(1.0),
            ast::BinOp::Sub => Some(-1.0),
            _ => None,
        };
        let parts: Vec<LinkedNode> = value.children().filter(|c| !c.kind().is_trivia()).collect();
        if let (Some(sign), [lhs, .., rhs]) = (sign, parts.as_slice()) {
            if let Some((v, u)) = signed_length(rhs) {
                return join_len(&node_text(lhs), sign * v + from_pt(delta, u), u);
            }
        }
    }
    let unit = if is_absolute(unit) { unit } else { Unit::Cm };
    join_len(&node_text(value), from_pt(delta, unit), unit)
}

/// An absolute length literal, maybe negated: `2cm`, `-2cm`.
fn signed_length(node: &LinkedNode) -> Option<(f64, Unit)> {
    let (v, u) = match node.get().cast::<ast::Expr>()? {
        ast::Expr::Numeric(n) => n.get(),
        ast::Expr::Unary(unary) if unary.op() == ast::UnOp::Neg => match unary.expr() {
            ast::Expr::Numeric(n) => {
                let (v, u) = n.get();
                (-v, u)
            }
            _ => return None,
        },
        _ => return None,
    };
    is_absolute(u).then_some((v, u))
}

/// `base` plus `value` in `unit`: `base + 1cm`, `base - 1cm`, or just `base`
/// when it rounds to nothing.
fn join_len(base: &str, value: f64, unit: Unit) -> String {
    let amount = fmt_len(value.abs(), unit);
    if amount == fmt_len(0.0, unit) {
        return base.to_string();
    }
    let op = if value < 0.0 { "-" } else { "+" };
    format!("{base} {op} {amount}")
}

// ---------------------------------------------------------------------------
// Pages.

#[derive(Clone, Copy, Debug)]
pub(crate) struct Rect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

impl Rect {
    /// The bounds of the box at `pos` of `size`, transformed by `ts`.
    pub fn new(ts: Transform, pos: Point, size: Size) -> Self {
        let corners = [
            Point::zero(),
            Point::with_x(size.x),
            Point::with_y(size.y),
            Point::new(size.x, size.y),
        ]
        .map(|c| (pos + c).transform(ts));
        let xs = corners.map(|p| p.x.to_pt());
        let ys = corners.map(|p| p.y.to_pt());
        Self {
            x0: xs.iter().copied().fold(f64::INFINITY, f64::min),
            y0: ys.iter().copied().fold(f64::INFINITY, f64::min),
            x1: xs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
            y1: ys.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        }
    }

    pub fn intersect(self, other: Rect) -> Option<Rect> {
        let r = Rect {
            x0: self.x0.max(other.x0),
            y0: self.y0.max(other.y0),
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
        };
        (r.x1 > r.x0 && r.y1 > r.y0).then_some(r)
    }

    pub fn shifted(self, (dx, dy): (f64, f64)) -> Rect {
        Rect {
            x0: self.x0 + dx,
            y0: self.y0 + dy,
            x1: self.x1 + dx,
            y1: self.y1 + dy,
        }
    }

    pub fn union(self, other: Rect) -> Rect {
        Rect {
            x0: self.x0.min(other.x0),
            y0: self.y0.min(other.y0),
            x1: self.x1.max(other.x1),
            y1: self.y1.max(other.y1),
        }
    }

    fn height(self) -> f64 {
        self.y1 - self.y0
    }

    fn xywh(self) -> [f64; 4] {
        [self.x0, self.y0, self.x1 - self.x0, self.y1 - self.y0]
    }

    fn edges(self) -> [f64; 4] {
        [self.x0, self.y0, self.x1, self.y1]
    }
}

enum Mark {
    /// A run of text, by the span of its first character.
    Text(Span, Rect),
    Image(Span, Rect),
}

/// What's on a page: its images, and its text when `text` is set.
fn page_marks(frame: &Frame, text: bool) -> Vec<Mark> {
    let mut marks = Vec::new();
    for (pos, item) in frame.items() {
        collect_item(*pos, item, Transform::identity(), None, text, &mut marks);
    }
    marks
}

fn all_images(doc: &PagedDocument) -> Vec<(usize, Span, Rect)> {
    let mut out = Vec::new();
    for (page, p) in doc.pages().iter().enumerate() {
        out.extend(
            page_marks(&p.frame, false)
                .into_iter()
                .filter_map(|m| match m {
                    Mark::Image(span, rect) => Some((page, span, rect)),
                    Mark::Text(..) => None,
                }),
        );
    }
    out
}

fn collect_item(
    pos: Point,
    item: &FrameItem,
    ts: Transform,
    clip: Option<Rect>,
    text: bool,
    out: &mut Vec<Mark>,
) {
    let clipped = |r: Rect| match clip {
        Some(c) => c.intersect(r),
        None => Some(r),
    };
    match item {
        FrameItem::Group(group) => {
            let ts = ts
                .pre_concat(Transform::translate(pos.x, pos.y))
                .pre_concat(group.transform);
            let clip = match &group.clip {
                Some(_) => {
                    let Some(r) = clipped(Rect::new(ts, Point::zero(), group.frame.size())) else {
                        return;
                    };
                    Some(r)
                }
                None => clip,
            };
            for (pos, item) in group.frame.items() {
                collect_item(*pos, item, ts, clip, text, out);
            }
        }
        FrameItem::Text(run) if text => {
            // One run of text can come from several places in the source (a
            // template's text around the content it was given): mark each part.
            let size = run.size;
            let mut emit = |span: Span, from: Abs, to: Abs| {
                let rect = Rect::new(
                    ts,
                    Point::new(pos.x + from, pos.y - size * 0.8),
                    Size::new(to - from, size * 1.05),
                );
                if let Some(rect) = clipped(rect) {
                    out.push(Mark::Text(span, rect));
                }
            };
            let mut x = Abs::zero();
            let mut part: Option<(Span, Abs)> = None;
            for glyph in &run.glyphs {
                let span = glyph.span.0;
                if !span.is_detached() && part.is_none_or(|(s, _)| s != span) {
                    if let Some((s, start)) = part {
                        emit(s, start, x);
                    }
                    part = Some((span, x));
                }
                x += glyph.x_advance.at(size);
            }
            if let Some((s, start)) = part {
                emit(s, start, x);
            }
        }
        FrameItem::Image(_, size, span) if !span.is_detached() => {
            if let Some(rect) = clipped(Rect::new(ts, pos, *size)) {
                out.push(Mark::Image(*span, rect));
            }
        }
        _ => {}
    }
}

/// Joins the runs of text of one block into lines.
fn merge_lines(mut rects: Vec<Rect>) -> Vec<Rect> {
    rects.sort_by(|a, b| a.y0.total_cmp(&b.y0).then(a.x0.total_cmp(&b.x0)));
    let mut lines: Vec<Rect> = Vec::new();
    'next: for r in rects {
        for line in lines.iter_mut().rev().take(4) {
            let overlap = r.y1.min(line.y1) - r.y0.max(line.y0);
            let h = r.height().min(line.height());
            let gap = r.x0.max(line.x0) - r.x1.min(line.x1);
            if overlap > 0.5 * h && gap < 0.6 * h.max(r.height()) {
                *line = line.union(r);
                continue 'next;
            }
        }
        lines.push(r);
    }
    lines
}

// ---------------------------------------------------------------------------
// Files.

/// The source of the project file (or untitled document) `span` points into.
fn project_source(world: &EditorWorld, span: Span) -> Option<(FileId, Source)> {
    let id = span.id()?;
    if !matches!(id.root(), VirtualRoot::Project) {
        return None;
    }
    if id != untitled_id() && world.path_for_id(id).is_none() {
        return None;
    }
    world.source(id).ok().map(|source| (id, source))
}

pub(crate) fn target_id(world: &EditorWorld, path: Option<&str>) -> Result<FileId, String> {
    match path {
        None => Ok(untitled_id()),
        Some(path) => world
            .id_for_path(Path::new(path))
            .ok_or_else(|| format!("{path} is outside the project folder")),
    }
}

fn file_path(world: &EditorWorld, id: FileId) -> Option<String> {
    world
        .path_for_id(id)
        .map(|p| p.to_string_lossy().into_owned())
}

fn utf16(source: &Source, byte: usize) -> u32 {
    source.lines().byte_to_utf16(byte).unwrap_or(0) as u32
}

/// An offset and the container it's in, from UTF-16 to bytes, checked.
fn byte_place(
    source: &Source,
    offset: u32,
    container: [u32; 2],
) -> Result<(usize, Range<usize>), String> {
    let lines = source.lines();
    let byte = |n: u32| lines.utf16_to_byte(n as usize);
    let stale = || "The document changed meanwhile. Try again.".to_string();
    let (offset, start, end) = (
        byte(offset).ok_or_else(stale)?,
        byte(container[0]).ok_or_else(stale)?,
        byte(container[1]).ok_or_else(stale)?,
    );
    if !(start <= offset && offset <= end && end <= source.text().len()) {
        return Err(stale());
    }
    Ok((offset, start..end))
}

/// The byte offset in `text` of its `n`th UTF-16 code unit.
fn utf16_to_byte_in(text: &str, n: u32) -> usize {
    let mut units = 0;
    for (i, c) in text.char_indices() {
        if units >= n as usize {
            return i;
        }
        units += c.len_utf16();
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insertion_keeps_blank_lines_around_the_block() {
        let text = "A\n\nB\n";
        let all = 0..text.len();
        // After A.
        let (r, s, at) = block_insertion(text, all.clone(), 1, "#x");
        assert_eq!((r, s.as_str(), at), (1..1, "\n\n#x", 2));
        // Before B.
        let (r, s, _) = block_insertion(text, all.clone(), 3, "#x");
        assert_eq!((r, s.as_str()), (3..3, "#x\n\n"));
        // After B, at the end.
        let (_, s, _) = block_insertion(text, all.clone(), 4, "#x");
        assert_eq!(s, "\n\n#x");
        // At the very start.
        let (_, s, at) = block_insertion(text, all, 0, "#x");
        assert_eq!((s.as_str(), at), ("#x\n\n", 0));
        // After a heading followed by a single line break.
        let text = "= H\nText";
        let (_, s, _) = block_insertion(text, 0..text.len(), 3, "#x");
        assert_eq!(s, "\n\n#x\n");
    }

    #[test]
    fn removal_closes_up_the_paragraphs() {
        let text = "A\n\n#x\n\nB\n";
        let (r, s) = block_removal(text, 0..text.len(), 3..5);
        assert_eq!((&text[r.clone()], s.as_str()), ("#x\n\n", ""));
        let text = "A\n\n#x\n";
        let (r, s) = block_removal(text, 0..text.len(), 3..5);
        assert_eq!((&text[r], s.as_str()), ("\n\n#x\n", "\n"));
        // Inside a paragraph, only itself.
        let text = "A #x B";
        let (r, _) = block_removal(text, 0..text.len(), 2..4);
        assert_eq!(r, 2..4);
    }

    #[test]
    fn lengths_keep_their_units() {
        assert_eq!(fmt_len(50.0 * 1.2, Unit::Percent), "60%");
        assert_eq!(fmt_len(6.0 * 0.5, Unit::Cm), "3cm");
        assert_eq!(fmt_len(1.0 / 3.0, Unit::In), "0.33in");
        assert_eq!(fmt_abs(72.0, Unit::In), "1in");
        assert_eq!(fmt_abs(28.346456, Unit::Cm), "1cm");
        assert_eq!(fmt_abs(10.0, Unit::Em), "0.35cm");
    }

    fn shift(code: &str, delta_pt: f64) -> String {
        let root = typst::syntax::parse_code(code);
        let node = LinkedNode::new(&root);
        let expr = node
            .children()
            .find(|c| c.get().cast::<ast::Expr>().is_some())
            .unwrap();
        shifted_len(&expr, delta_pt, Unit::Cm)
    }

    #[test]
    fn offsets_shift_in_place() {
        let cm = 72.0 / 2.54;
        assert_eq!(shift("2cm", cm), "3cm");
        assert_eq!(shift("-1.01cm", cm), "-0.01cm");
        assert_eq!(shift("-1cm", 2.0 * cm), "1cm");
        assert_eq!(shift("-1cm", 0.01), "-1cm");
        assert_eq!(shift("50% + 1cm", -2.0 * cm), "50% - 1cm");
        assert_eq!(shift("50% - 1cm", cm), "50%");
        assert_eq!(shift("50%", cm), "50% + 1cm");
        assert_eq!(shift("1em", -cm), "1em - 1cm");
        assert_eq!(shift("1em", 0.001), "1em");
    }
}
