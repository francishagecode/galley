//! Typing on the page itself.
//!
//! The page editor shows pages as canvases and asks for everything it needs
//! about an edit at once: the edit goes in, and back come the parts of the
//! pages on screen that look different, as pixels, and where each letter is and
//! what it is in the source. A key press usually changes a line or two, so
//! that's all that is drawn.
//!
//! Answers are binary: the length of a JSON header, the header, and then what
//! it points into, four bytes aligned.

use std::collections::HashMap;
use std::ops::Range;

use parking_lot::Mutex;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use typst::foundations::{Content, Smart};
use typst::introspection::{Location, Tag};
use typst::layout::{Abs, Frame, FrameItem, GroupItem, Point, Sides, Size, Transform};
use typst::model::ParElem;
use typst::syntax::{FileId, LinkedNode, Source, Span, SyntaxKind};
use typst::text::{FontInstance, TextItem};
use typst::utils::{hash128, Scalar};
use typst::visualize::Paint;
use typst_layout::Page;
use typst_render::RenderOptions;

use crate::visual::Rect;

/// Stands in for text in an empty paragraph or list item, so that there's a
/// line for the cursor to be on. It's only ever in what is compiled for the
/// page editor.
pub const GHOST: char = '\u{a0}';

/// A page on screen, as the page editor has it.
#[derive(Deserialize)]
pub struct Shown {
    pub index: usize,
    /// How wide its canvas is, in pixels.
    pub width: u32,
    /// What's on the canvas, if anything.
    pub hash: Option<String>,
    /// Whether it needs to know where the text is even if nothing changed.
    #[serde(default)]
    pub layer: bool,
}

/// The file that is being edited, as it was compiled.
#[derive(Clone)]
pub struct Text {
    pub id: FileId,
    pub source: Source,
    /// Where the ghost is, in UTF-16 units.
    pub ghost: Option<u32>,
}

/// What the page editor gets for a page.
#[derive(Serialize)]
pub struct View {
    index: usize,
    hash: String,
    /// The size of the whole page in pixels.
    width: u32,
    height: u32,
    /// The parts to put on the canvas: x, y, width, height and where the
    /// pixels are in the answer, four bytes each.
    patches: Vec<[usize; 5]>,
    layer: Option<Layer>,
}

/// Where the text of a page is. The numbers are in the answer from `at`, in
/// points from the page's top left:
///
/// - `runs` of eight: baseline, size, ascent, descent, the first cluster, how
///   many there are, font and colour. The last four are whole numbers;
/// - `clusters` of five: left, width, then as whole numbers where they come
///   from and up to where in the source, and flags;
/// - `boxes` of six: left, top, right, bottom of images and shapes, and as whole
///   numbers where they come from.
#[derive(Serialize)]
struct Layer {
    at: usize,
    runs: usize,
    clusters: usize,
    boxes: usize,
    fonts: Vec<usize>,
    colors: Vec<Option<String>>,
}

const NOWHERE: u32 = u32::MAX;
/// The cluster is all of its source, like a shorthand or what code makes: no
/// place within it is known.
const WHOLE: u32 = 1;
/// The ghost.
const IS_GHOST: u32 = 2;
/// It's turned, so it has no place in a line.
const TURNED: u32 = 4;

/// Builds an answer: the header's numbers point into what is added.
#[derive(Default)]
pub struct Answer {
    data: Vec<u8>,
}

impl Answer {
    fn put(&mut self, bytes: &[u8]) -> usize {
        let at = self.data.len();
        self.data.extend_from_slice(bytes);
        self.data.resize(self.data.len().next_multiple_of(4), 0);
        at
    }

    pub fn finish(self, header: &impl Serialize) -> Result<Vec<u8>, String> {
        let mut json = serde_json::to_vec(header).map_err(|e| e.to_string())?;
        // Spaces are fine at the end of JSON.
        json.resize(json.len().next_multiple_of(4), b' ');
        let mut out = Vec::with_capacity(4 + json.len() + self.data.len());
        out.extend_from_slice(&(json.len() as u32).to_le_bytes());
        out.extend_from_slice(&json);
        out.extend_from_slice(&self.data);
        Ok(out)
    }
}

/// The fonts that layers have named, by number.
#[derive(Default)]
pub struct Fonts(Vec<FontInstance>);

impl Fonts {
    fn number(&mut self, font: &FontInstance) -> usize {
        self.0.iter().position(|f| f == font).unwrap_or_else(|| {
            self.0.push(font.clone());
            self.0.len() - 1
        })
    }
}

/// What `page` looks like now, on a canvas that has `old` on it.
pub fn view(
    answer: &mut Answer,
    fonts: &Mutex<Fonts>,
    shown: &Shown,
    hash: &str,
    page: &Page,
    old: Option<&Page>,
    text: Option<&Text>,
) -> View {
    let same = shown.hash.as_deref() == Some(hash);
    let scale = f64::from(shown.width) / page.frame.width().to_pt();
    let height = (page.frame.height().to_pt() * scale).round().max(1.0) as u32;
    let whole = PixelRect {
        x: 0,
        y: 0,
        w: shown.width,
        h: height,
    };
    let areas = if same {
        vec![]
    } else {
        old.filter(|old| old.frame.size() == page.frame.size() && old.fill == page.fill)
            .and_then(|old| changed(&old.frame, &page.frame))
            .map(|rects| merged(rects, scale, whole))
            .unwrap_or_else(|| vec![whole])
    };
    let patches = areas
        .into_iter()
        .map(|area| {
            let pixels = draw(page, scale, area);
            let at = answer.put(&pixels);
            [area.x, area.y, area.w, area.h, at as u32].map(|n| n as usize)
        })
        .collect();
    View {
        index: shown.index,
        hash: hash.into(),
        width: shown.width,
        height,
        patches,
        layer: (!same || shown.layer).then(|| layer(answer, fonts, page, text)),
    }
}

// ---------------------------------------------------------------------------
// What looks different.

/// Something on a page, with a hash of how it looks and where.
struct Mark<'a> {
    hash: u128,
    pos: Point,
    ts: Transform,
    clip: Option<Rect>,
    item: &'a FrameItem,
}

/// Lists what is drawn on a page.
fn marks<'a>(frame: &'a Frame, ts: Transform, clip: Option<Rect>, out: &mut Vec<Mark<'a>>) {
    for (pos, item) in frame.items() {
        let pos = *pos;
        let hash = match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                let clip = match &group.clip {
                    Some(curve) => {
                        // Its shape matters too, not only its bounds.
                        out.push(Mark {
                            hash: hash128(&(curve, ts)),
                            pos: Point::zero(),
                            ts,
                            clip,
                            item,
                        });
                        let area = Rect::new(ts, Point::zero(), group.frame.size());
                        match clip.map_or(Some(area), |c| c.intersect(area)) {
                            Some(area) => Some(area),
                            None => continue,
                        }
                    }
                    None => clip,
                };
                marks(&group.frame, ts, clip, out);
                continue;
            }
            FrameItem::Text(run) => {
                // Not where its text comes from, which changes all the time.
                let glyphs: Vec<_> = run
                    .glyphs
                    .iter()
                    .map(|g| (g.id, g.x_advance, g.x_offset, g.y_advance, g.y_offset))
                    .collect();
                hash128(&(&run.font, run.size, &run.fill, &run.stroke, glyphs, pos, ts))
            }
            FrameItem::Shape(shape, _) => hash128(&(shape, pos, ts)),
            FrameItem::Image(image, size, _) => hash128(&(image, size, pos, ts)),
            FrameItem::Link(..) | FrameItem::Tag(_) => continue,
        };
        out.push(Mark {
            hash,
            pos,
            ts,
            clip,
            item,
        });
    }
}

fn is_solid(paint: &Paint) -> bool {
    matches!(paint, Paint::Solid(_))
}

/// Whether everything is painted in plain colours.
fn is_flat(frame: &Frame) -> bool {
    frame.items().all(|(_, item)| match item {
        FrameItem::Group(group) => is_flat(&group.frame),
        FrameItem::Text(run) => {
            is_solid(&run.fill) && run.stroke.as_ref().is_none_or(|s| is_solid(&s.paint))
        }
        FrameItem::Shape(shape, _) => {
            shape.fill.as_ref().is_none_or(is_solid)
                && shape.stroke.as_ref().is_none_or(|s| is_solid(&s.paint))
        }
        _ => true,
    })
}

impl Mark<'_> {
    fn rect(&self) -> Option<Rect> {
        let rect = match self.item {
            FrameItem::Text(run) => {
                let ink = run.bbox();
                if !ink.min.y.to_pt().is_finite() || !ink.max.y.to_pt().is_finite() {
                    return None; // only spaces
                }
                let top = ink.min.y.min(ink.max.y);
                let bottom = ink.min.y.max(ink.max.y);
                let left = ink.min.x.min(ink.max.x);
                let right = ink.min.x.max(ink.max.x);
                Rect::new(
                    self.ts,
                    self.pos + Point::new(left, top),
                    Size::new(right - left, bottom - top),
                )
            }
            FrameItem::Shape(shape, _) => {
                let bounds = shape.bbox(true);
                Rect::new(self.ts, self.pos + bounds.min, bounds.size())
            }
            FrameItem::Image(_, size, _) => Rect::new(self.ts, self.pos, *size),
            FrameItem::Group(group) => Rect::new(self.ts, self.pos, group.frame.size()),
            _ => return None,
        };
        match self.clip {
            Some(clip) => clip.intersect(rect),
            None => Some(rect),
        }
    }
}

/// Where the two look different. None when it's best to draw all of it.
fn changed(old: &Frame, new: &Frame) -> Option<Vec<Rect>> {
    if !is_flat(old) || !is_flat(new) {
        return None;
    }
    let (mut before, mut after) = (vec![], vec![]);
    marks(old, Transform::identity(), None, &mut before);
    marks(new, Transform::identity(), None, &mut after);
    let mut counts: HashMap<u128, i32> = HashMap::with_capacity(before.len());
    for mark in &before {
        *counts.entry(mark.hash).or_default() += 1;
    }
    // What's in both, in each order.
    let mut rects = vec![];
    let mut kept_after = Vec::with_capacity(after.len());
    for mark in &after {
        match counts.get_mut(&mark.hash) {
            Some(n) if *n > 0 => {
                *n -= 1;
                kept_after.push(mark.hash);
            }
            _ => rects.extend(mark.rect()),
        }
    }
    let mut kept_before = Vec::with_capacity(before.len());
    for mark in before.iter().rev() {
        match counts.get_mut(&mark.hash) {
            Some(n) if *n > 0 => {
                *n -= 1;
                rects.extend(mark.rect());
            }
            _ => kept_before.push(mark.hash),
        }
    }
    kept_before.reverse();
    // One thing now lies on another that was on it.
    (kept_before == kept_after).then_some(rects)
}

/// A part of a page's canvas.
#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelRect {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

/// The parts of the canvas that `rects`, in points, are in.
fn merged(rects: Vec<Rect>, scale: f64, page: PixelRect) -> Vec<PixelRect> {
    let clamp = |v: f64, max: u32| v.clamp(0.0, f64::from(max)) as u32;
    let mut parts: Vec<[u32; 4]> = rects
        .into_iter()
        .map(|r| {
            [
                clamp((r.x0 * scale).floor() - 1.0, page.w),
                clamp((r.y0 * scale).floor() - 1.0, page.h),
                clamp((r.x1 * scale).ceil() + 1.0, page.w),
                clamp((r.y1 * scale).ceil() + 1.0, page.h),
            ]
        })
        .filter(|[x0, y0, x1, y1]| x0 < x1 && y0 < y1)
        .collect();
    parts.sort_unstable_by_key(|r| r[1]);
    let mut out: Vec<[u32; 4]> = vec![];
    for [x0, y0, x1, y1] in parts {
        match out.last_mut() {
            Some(last) if y0 <= last[3] + 2 => {
                *last = [last[0].min(x0), last[1], last[2].max(x1), last[3].max(y1)];
            }
            _ => out.push([x0, y0, x1, y1]),
        }
    }
    out.into_iter()
        .map(|[x0, y0, x1, y1]| PixelRect {
            x: x0,
            y: y0,
            w: x1 - x0,
            h: y1 - y0,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Drawing part of a page.

/// How tall the strips are that a large part is drawn in, side by side.
const STRIP: u32 = 160;

/// Draws a part of `page`, as RGBA pixels the way a canvas takes them.
fn draw(page: &Page, scale: f64, area: PixelRect) -> Vec<u8> {
    let row = area.w as usize * 4;
    let mut pixels = vec![0; row * area.h as usize];
    // A gradient goes over all of what it's on, so it can't be cut.
    if !page.fill_or_white().as_ref().is_none_or(is_solid) || !is_flat(&page.frame) {
        let options = RenderOptions {
            pixel_per_pt: Scalar::new(scale),
            render_bleed: false,
        };
        let pixmap = typst_render::render(page, &options);
        for (y, line) in pixels.chunks_exact_mut(row).enumerate() {
            let start = ((area.y as usize + y) * pixmap.width() as usize + area.x as usize) * 4;
            if let Some(from) = pixmap.data().get(start..start + row) {
                line.copy_from_slice(from);
            }
        }
        straight(&mut pixels);
        return pixels;
    }
    pixels
        .par_chunks_mut(row * STRIP as usize)
        .enumerate()
        .for_each(|(i, out)| {
            let strip = PixelRect {
                y: area.y + i as u32 * STRIP,
                h: (out.len() / row) as u32,
                ..area
            };
            draw_strip(page, scale, strip, out);
        });
    pixels
}

fn draw_strip(page: &Page, scale: f64, area: PixelRect, out: &mut [u8]) {
    let pt = |px: u32| f64::from(px) / scale;
    let part = Rect {
        x0: pt(area.x),
        y0: pt(area.y),
        x1: pt(area.x + area.w),
        y1: pt(area.y + area.h),
    };
    let size = Size::new(Abs::pt(part.x1 - part.x0), Abs::pt(part.y1 - part.y0));
    let mut frame = crop(&page.frame, Transform::identity(), part);
    frame.translate(Point::new(Abs::pt(-part.x0), Abs::pt(-part.y0)));
    frame.set_size(size);
    let page = Page {
        frame,
        bleed: Sides::default(),
        fill: match &page.fill {
            Smart::Auto => Smart::Auto,
            Smart::Custom(fill) => Smart::Custom(fill.clone()),
        },
        numbering: None,
        supplement: Content::empty(),
        number: 0,
    };
    let options = RenderOptions {
        pixel_per_pt: Scalar::new(scale),
        render_bleed: false,
    };
    let pixmap = typst_render::render(&page, &options);
    let len = out.len().min(pixmap.data().len());
    out[..len].copy_from_slice(&pixmap.data()[..len]);
    straight(out);
}

/// From colours that are multiplied with their opacity to ones that aren't.
fn straight(pixels: &mut [u8]) {
    for p in pixels.chunks_exact_mut(4) {
        let a = u32::from(p[3]);
        if a != 255 && a != 0 {
            for c in &mut p[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
}

/// What of `frame` may be seen in `part`, in the same groups.
fn crop(frame: &Frame, ts: Transform, part: Rect) -> Frame {
    let mut out = Frame::new(frame.size(), frame.kind());
    for (pos, item) in frame.items() {
        let rect = match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                let inner = crop(&group.frame, ts, part);
                if !inner.is_empty() {
                    let group = GroupItem {
                        transform: group.transform,
                        clip: group.clip.clone(),
                        ..GroupItem::new(inner)
                    };
                    out.push(*pos, FrameItem::Group(group));
                }
                continue;
            }
            // Generous, as measuring it would take longer than drawing it.
            FrameItem::Text(run) => {
                let around = run.size * 4.0;
                Rect::new(
                    ts,
                    *pos - Point::splat(around),
                    Size::new(run.width() + around * 2.0, around * 2.0),
                )
            }
            FrameItem::Shape(shape, _) => {
                let bounds = shape.bbox(true);
                Rect::new(ts, *pos + bounds.min, bounds.size())
            }
            FrameItem::Image(_, size, _) => Rect::new(ts, *pos, *size),
            FrameItem::Link(..) | FrameItem::Tag(_) => continue,
        };
        // Lines have no height or no width.
        let is_near = rect.x1 >= part.x0 - 1.0
            && rect.x0 <= part.x1 + 1.0
            && rect.y1 >= part.y0 - 1.0
            && rect.y0 <= part.y1 + 1.0;
        if is_near {
            out.push(*pos, item.clone());
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Where the text is.

/// What a span is in the file.
struct Origin {
    /// Its range in bytes, and where it starts in UTF-16.
    range: Range<usize>,
    start: u32,
    end: u32,
    /// Its characters are the ones in the source, one for one.
    is_text: bool,
    is_ascii: bool,
}

struct Reader<'a> {
    text: Option<&'a Text>,
    origins: HashMap<Span, Option<Origin>>,
    runs: Vec<[u32; 8]>,
    clusters: Vec<[u32; 5]>,
    boxes: Vec<[u32; 6]>,
    fonts: Vec<FontInstance>,
    colors: Vec<Option<String>>,
    /// What the text is part of, which says where it's from when its letters
    /// don't: "Figure 2" is from `@fig`.
    open: Vec<(Location, Span)>,
}

fn layer(answer: &mut Answer, fonts: &Mutex<Fonts>, page: &Page, text: Option<&Text>) -> Layer {
    let mut reader = Reader {
        text,
        origins: HashMap::new(),
        runs: vec![],
        clusters: vec![],
        boxes: vec![],
        fonts: vec![],
        colors: vec![],
        open: vec![],
    };
    reader.frame(&page.frame, Transform::identity());
    let words = |rows: Vec<u32>| -> Vec<u8> { rows.iter().flat_map(|n| n.to_le_bytes()).collect() };
    let at = answer.put(&words(reader.runs.concat()));
    answer.put(&words(reader.clusters.concat()));
    answer.put(&words(reader.boxes.concat()));
    Layer {
        at,
        runs: reader.runs.len(),
        clusters: reader.clusters.len(),
        boxes: reader.boxes.len(),
        // Never held while a page is drawn: a thread of the pool that waits for
        // its strips takes on another page meanwhile, and would wait for itself.
        fonts: {
            let mut fonts = fonts.lock();
            reader.fonts.iter().map(|f| fonts.number(f)).collect()
        },
        colors: reader.colors,
    }
}

fn bits(pt: f64) -> u32 {
    (pt as f32).to_bits()
}

impl Reader<'_> {
    fn origin(&mut self, span: Span) -> Option<&Origin> {
        let text = self.text?;
        if span.id() != Some(text.id) {
            return None;
        }
        self.origins
            .entry(span)
            .or_insert_with(|| {
                let node: LinkedNode = text.source.find(span)?;
                let range = node.range();
                let lines = text.source.lines();
                Some(Origin {
                    start: lines.byte_to_utf16(range.start)? as u32,
                    end: lines.byte_to_utf16(range.end)? as u32,
                    is_text: matches!(node.kind(), SyntaxKind::Text | SyntaxKind::MathText),
                    is_ascii: text.source.text()[range.clone()].is_ascii(),
                    range,
                })
            })
            .as_ref()
    }

    /// Where a cluster comes from, and flags.
    fn place(&mut self, span: Span, offset: usize, length: usize) -> (u32, u32, u32) {
        let Some(text) = self.text else {
            return (NOWHERE, NOWHERE, 0);
        };
        let Some(origin) = self.origin(span) else {
            return (NOWHERE, NOWHERE, 0);
        };
        let (from, to, flags) = if !origin.is_text {
            (origin.start, origin.end, WHOLE)
        } else if origin.is_ascii {
            let from = (origin.start + offset as u32).min(origin.end);
            (from, (from + length as u32).min(origin.end), 0)
        } else {
            let source = &text.source.text()[origin.range.clone()];
            let units = |to: usize| {
                let to = (0..=to.min(source.len()))
                    .rev()
                    .find(|i| source.is_char_boundary(*i))
                    .unwrap_or(0);
                source[..to].encode_utf16().count() as u32
            };
            (
                origin.start + units(offset),
                origin.start + units(offset + length),
                0,
            )
        };
        // The ghost isn't in what the editor has.
        match text.ghost {
            Some(ghost) if from == ghost && to == ghost + 1 => (ghost, ghost, IS_GHOST),
            Some(ghost) => {
                let real = |at: u32| if at > ghost { at - 1 } else { at };
                (real(from), real(to), flags)
            }
            None => (from, to, flags),
        }
    }

    fn frame(&mut self, frame: &Frame, ts: Transform) {
        for (pos, item) in frame.items() {
            match item {
                FrameItem::Group(group) => {
                    let ts = ts
                        .pre_concat(Transform::translate(pos.x, pos.y))
                        .pre_concat(group.transform);
                    self.frame(&group.frame, ts);
                }
                FrameItem::Text(run) => self.run(*pos, run, ts),
                FrameItem::Shape(shape, span) => {
                    let bounds = shape.bbox(true);
                    self.area(Rect::new(ts, *pos + bounds.min, bounds.size()), *span);
                }
                FrameItem::Image(_, size, span) => {
                    self.area(Rect::new(ts, *pos, *size), *span);
                }
                FrameItem::Tag(Tag::Start(elem, _)) => {
                    // A paragraph has the span of what's first in it.
                    if let (Some(location), false) = (elem.location(), elem.is::<ParElem>()) {
                        self.open.push((location, elem.span()));
                    }
                }
                FrameItem::Tag(Tag::End(location, ..)) => {
                    self.open.retain(|(open, _)| open != location);
                }
                FrameItem::Link(..) => {}
            }
        }
    }

    fn area(&mut self, rect: Rect, span: Span) {
        let (from, to, _) = self.place(span, 0, 0);
        if from != NOWHERE {
            let [x0, y0, x1, y1] = [rect.x0, rect.y0, rect.x1, rect.y1].map(bits);
            self.boxes.push([x0, y0, x1, y1, from, to]);
        }
    }

    fn run(&mut self, pos: Point, run: &TextItem, ts: Transform) {
        let is_straight = ts.kx.is_zero() && ts.ky.is_zero() && ts.sx.get() > 0.0;
        let turned = if is_straight { 0 } else { TURNED };
        let (sx, sy) = (ts.sx.get(), ts.sy.get().abs());
        let size = run.size.to_pt() * if is_straight { sy } else { 1.0 };
        let metrics = run.font.metrics();
        let font = position(&mut self.fonts, &run.font);
        let color = match &run.fill {
            Paint::Solid(color) => Some(color.to_hex().to_string()),
            _ => None,
        };
        let color = position(&mut self.colors, &color);
        let first = self.clusters.len();
        let mut x = pos.x;
        let mut i = 0;
        while i < run.glyphs.len() {
            // Several glyphs can be one letter, and one glyph several.
            let glyph = &run.glyphs[i];
            let start = x;
            let mut end = i;
            while end < run.glyphs.len()
                && run.glyphs[end].range == glyph.range
                && run.glyphs[end].span == glyph.span
            {
                x += run.glyphs[end].x_advance.at(run.size);
                end += 1;
            }
            i = end;
            let left = Point::new(start, pos.y).transform(ts);
            let (mut from, mut to, mut flags) =
                self.place(glyph.span.0, glyph.span.1.into(), glyph.range().len());
            if from == NOWHERE && glyph.span.0.is_detached() {
                if let Some((_, span)) = self.open.last().copied() {
                    (from, to, flags) = self.place(span, 0, 0);
                    flags |= WHOLE;
                }
            }
            self.clusters.push([
                bits(left.x.to_pt()),
                bits((x - start).to_pt() * sx),
                from,
                to,
                flags | turned,
            ]);
        }
        let baseline = pos.transform(ts).y.to_pt();
        self.runs.push([
            bits(baseline),
            bits(size),
            bits(metrics.ascender.get() * size),
            bits(-metrics.descender.get() * size),
            first as u32,
            (self.clusters.len() - first) as u32,
            font,
            color,
        ]);
    }
}

fn position<T: PartialEq + Clone>(list: &mut Vec<T>, value: &T) -> u32 {
    let at = list.iter().position(|v| v == value).unwrap_or_else(|| {
        list.push(value.clone());
        list.len() - 1
    });
    at as u32
}

// ---------------------------------------------------------------------------
// Letters, to show what is typed before it's been laid out.

/// The shapes of `chars` in a font: how wide they are and their outline, in ems.
#[derive(Serialize)]
pub struct Letters(HashMap<char, (f64, String)>);

pub fn letters(fonts: &Fonts, font: usize, chars: &str) -> Option<Letters> {
    let font = fonts.0.get(font)?;
    let face = font.ttf();
    let upem = font.units_per_em();
    let letters = chars
        .chars()
        .filter_map(|c| {
            let id = face.glyph_index(c)?;
            let advance = font.x_advance(id.0)?.get();
            let mut path = Outline {
                path: String::new(),
                scale: 1.0 / upem,
            };
            let _ = face.outline_glyph(id, &mut path);
            Some((c, (advance, path.path)))
        })
        .collect();
    Some(Letters(letters))
}

/// Writes an outline as an SVG path, y down.
struct Outline {
    path: String,
    scale: f64,
}

impl Outline {
    fn add(&mut self, op: char, points: &[f32]) {
        self.path.push(op);
        for (i, v) in points.iter().enumerate() {
            let v = f64::from(*v) * self.scale * if i % 2 == 0 { 1.0 } else { -1.0 };
            if i > 0 {
                self.path.push(' ');
            }
            self.path.push_str(&format!("{:.4}", v + 0.0));
        }
    }
}

impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.add('M', &[x, y]);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.add('L', &[x, y]);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.add('Q', &[x1, y1, x, y]);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.add('C', &[x1, y1, x2, y2, x, y]);
    }
    fn close(&mut self) {
        self.path.push('Z');
    }
}
