//! The text on the pages: finding some of it, and all of a page's. Not everything
//! on a page is in the source as it's shown, like "Figure 3", or what code makes.

use serde::{Deserialize, Serialize};
use typst::layout::{Abs, Frame, FrameItem, Point, Size, Transform};
use typst::text::TextItem;
use typst_layout::PagedDocument;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::visual::Rect;

/// More than anyone goes through one by one, and few enough to mark on the pages.
const MOST: usize = 2000;

const SOFT_HYPHEN: char = '\u{ad}'; // what Typst breaks a word with

#[derive(Deserialize)]
pub struct FindArgs {
    query: String,
}

#[derive(Serialize, Default)]
pub struct Found {
    /// How many there are; `matches` has the first of them.
    total: usize,
    matches: Vec<Match>,
}

#[derive(Serialize)]
struct Match {
    page: usize,
    /// `[x, y, width, height]` in points: one for each line that it's on.
    rects: Vec<[f64; 4]>,
}

/// A run of text on a page.
struct Run<'a> {
    text: &'a TextItem,
    pos: Point,
    ts: Transform,
}

/// A character of a page's text, which goes from `x0` to `x1` in its run. Between
/// two runs there can be one that's in neither: a space, or the end of a line.
struct Char {
    c: char,
    run: Option<usize>,
    x0: Abs,
    x1: Abs,
}

fn runs<'a>(frame: &'a Frame, ts: Transform, out: &mut Vec<Run<'a>>) {
    for (pos, item) in frame.items() {
        match item {
            FrameItem::Group(group) => {
                let ts = ts
                    .pre_concat(Transform::translate(pos.x, pos.y))
                    .pre_concat(group.transform);
                runs(&group.frame, ts, out);
            }
            FrameItem::Text(text) => out.push(Run {
                text,
                pos: *pos,
                ts,
            }),
            _ => {}
        }
    }
}

/// What's between two runs: nothing, a space, or the end of a line.
fn between(a: &Run, b: &Run) -> Option<char> {
    let size = a.text.size.max(b.text.size);
    let end = Point::new(a.pos.x + a.text.width(), a.pos.y).transform(a.ts);
    let start = b.pos.transform(b.ts);
    // Text that's turned is taken for one line after the other, unless it goes on
    // from the same point.
    let (dx, dy) = (start.x - end.x, (start.y - end.y).abs());
    if dy > size * 0.6 || dx < size * -0.5 {
        Some('\n')
    } else if dx > size * 0.12 {
        Some(' ')
    } else {
        None
    }
}

/// The text of `runs` in order, with the words that were broken put together.
fn characters(runs: &[Run]) -> Vec<Char> {
    let mut out: Vec<Char> = Vec::new();
    for (i, run) in runs.iter().enumerate() {
        if i > 0 {
            if let Some(c) = between(&runs[i - 1], run) {
                let broken = c == '\n' && out.last().is_some_and(|last| last.c == SOFT_HYPHEN);
                if broken {
                    out.pop();
                } else if out.last().is_none_or(|last| c == '\n' || last.c != ' ') {
                    let (x0, x1) = (Abs::zero(), Abs::zero());
                    out.push(Char {
                        c,
                        run: None,
                        x0,
                        x1,
                    });
                }
            }
        }
        let mut x = Abs::zero();
        let mut glyphs: Vec<_> = (run.text.glyphs.iter())
            .map(|glyph| {
                let x0 = x;
                x += glyph.x_advance.at(run.text.size);
                (
                    usize::from(glyph.range.start)..usize::from(glyph.range.end),
                    x0,
                    x,
                )
            })
            .collect();
        // From right to left, the first glyph is the last of the text.
        glyphs.sort_by_key(|(range, ..)| range.start);
        for (range, x0, x1) in glyphs {
            let text = run.text.text.get(range).unwrap_or_default();
            // A ligature is as many characters, next to each other.
            let each = (x1 - x0) / text.chars().count().max(1) as f64;
            for (n, c) in text.chars().enumerate() {
                let x0 = x0 + each * n as f64;
                let x1 = x0 + each;
                out.push(Char {
                    c,
                    run: Some(i),
                    x0,
                    x1,
                });
            }
        }
    }
    out
}

/// What `c` is when it's looked for: without its case, the shape of a quote or a
/// dash, and the look that math gives to letters. Accents come after their letter.
fn folded(c: char, mut each: impl FnMut(char)) {
    if c.is_ascii() {
        return each(if c.is_whitespace() {
            ' '
        } else {
            c.to_ascii_lowercase()
        });
    }
    for c in [c].into_iter().nfkd().flat_map(char::to_lowercase) {
        match c {
            '‘' | '’' | '‚' | '‛' | '′' => each('\''),
            '“' | '”' | '„' | '‟' | '″' => each('"'),
            '‐' | '‑' | '‒' | '–' | '—' | '−' => each('-'),
            SOFT_HYPHEN => {}
            c if c.is_whitespace() => each(' '),
            c => each(c),
        }
    }
}

/// A query as it's looked for, and whether it has accents (without any, they don't matter).
fn wanted(query: &str) -> (Vec<char>, bool) {
    let mut chars: Vec<char> = Vec::new();
    for c in query.trim().chars() {
        folded(c, |c| {
            if c != ' ' || chars.last() != Some(&' ') {
                chars.push(c);
            }
        });
    }
    let accents = chars.iter().any(|c| is_combining_mark(*c));
    (chars, accents)
}

pub fn find(doc: &PagedDocument, args: &FindArgs) -> Found {
    let (query, accents) = wanted(&args.query);
    let mut found = Found::default();
    if query.is_empty() {
        return found;
    }
    for (page, content) in doc.pages().iter().enumerate() {
        let mut runs_here = Vec::new();
        runs(&content.frame, Transform::identity(), &mut runs_here);
        let chars = characters(&runs_here);
        // What's compared, and which character of the page each is from.
        let mut text: Vec<(char, usize)> = Vec::with_capacity(chars.len());
        for (i, char) in chars.iter().enumerate() {
            folded(char.c, |c| {
                let again = c == ' ' && text.last().is_some_and(|(last, _)| *last == ' ');
                if !again && (accents || !is_combining_mark(c)) {
                    text.push((c, i));
                }
            });
        }
        let mut at = 0;
        while at + query.len() <= text.len() {
            // After a dash, a line's end isn't a space: "well-" and "known".
            let Some(len) = matches(&text[at..], &query, &chars) else {
                at += 1;
                continue;
            };
            found.total += 1;
            if found.matches.len() < MOST {
                let range = text[at].1..text[at + len - 1].1 + 1;
                let rects = rects(&chars[range], &runs_here);
                found.matches.push(Match { page, rects });
            }
            at += len;
        }
    }
    found
}

/// How much of `text` is `query`, if it starts with it.
fn matches(text: &[(char, usize)], query: &[char], chars: &[Char]) -> Option<usize> {
    let mut at = 0;
    for &wanted in query {
        let (mut c, i) = *text.get(at)?;
        let line_end = chars[i].c == '\n';
        if line_end && c != wanted && at > 0 && text[at - 1].0 == '-' {
            at += 1;
            c = text.get(at)?.0;
        }
        if c != wanted {
            return None;
        }
        at += 1;
    }
    Some(at)
}

/// Where `chars` are on the page: a rectangle for each run, or fewer where they touch.
fn rects(chars: &[Char], runs: &[Run]) -> Vec<[f64; 4]> {
    let mut parts: Vec<(usize, Abs, Abs)> = Vec::new();
    for char in chars {
        let Some(run) = char.run else { continue };
        match parts.last_mut() {
            Some((last, x0, x1)) if *last == run => {
                *x0 = (*x0).min(char.x0);
                *x1 = (*x1).max(char.x1);
            }
            _ => parts.push((run, char.x0, char.x1)),
        }
    }
    let mut out: Vec<Rect> = Vec::new();
    for (run, x0, x1) in parts {
        let Run { text, pos, ts } = &runs[run];
        let top = pos.y - text.size * 0.85;
        let rect = Rect::new(
            *ts,
            Point::new(pos.x + x0, top),
            Size::new(x1 - x0, text.size * 1.15),
        );
        match out.last_mut() {
            // The next word of the same line.
            Some(last)
                if (last.y0 - rect.y0).abs() < 0.5
                    && (last.y1 - rect.y1).abs() < 0.5
                    && (0.0..text.size.to_pt()).contains(&(rect.x0 - last.x1)) =>
            {
                last.x1 = rect.x1
            }
            _ => out.push(rect),
        }
    }
    let round = |n: f64| (n * 100.0).round() / 100.0;
    out.iter()
        .map(|r| [r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0].map(round))
        .collect()
}

/// All the text of a page, line by line.
pub fn page_text(doc: &PagedDocument, page: usize) -> Result<String, String> {
    let page = doc.pages().get(page).ok_or("there's no such page")?;
    let mut runs_here = Vec::new();
    runs(&page.frame, Transform::identity(), &mut runs_here);
    let text: String = characters(&runs_here).iter().map(|char| char.c).collect();
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    Ok(lines.join("\n").replace(SOFT_HYPHEN, "").trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_is_looked_for_whatever_its_quotes_and_case() {
        let chars = |query| wanted(query).0.into_iter().collect::<String>();
        assert_eq!(chars("  Don’t  “GO” 1–2 "), "don't \"go\" 1-2");
        assert_eq!(chars("𝑥 = ﬁ"), "x = fi");
        assert_eq!(wanted("Café"), ("cafe\u{301}".chars().collect(), true));
        assert!(!wanted("cafe").1);
    }
}
