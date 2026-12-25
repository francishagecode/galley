//! Growing a selection by what's written there: a word, the markup or call it's
//! in, the sentence, the paragraph, the section, everything.

use std::ops::Range;

use serde::{Deserialize, Serialize};
use typst::syntax::{LinkedNode, Source, SyntaxKind};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowArgs {
    text: String,
    /// The selections, as UTF-16 offsets.
    ranges: Vec<Span>,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct Span(u32, u32);

/// The next larger selection for each of `ranges`; the same one if there's none.
pub fn grow(args: GrowArgs) -> Result<Vec<Span>, String> {
    let source = Source::detached(args.text);
    let lines = source.lines();
    let root = LinkedNode::new(source.root());
    Ok(args
        .ranges
        .into_iter()
        .map(|span| {
            let grown = || {
                let from = lines.utf16_to_byte(span.0 as usize)?;
                let to = lines.utf16_to_byte(span.1 as usize)?;
                let found = larger(&root, source.text(), from..to)?;
                let from = lines.byte_to_utf16(found.start)?;
                let to = lines.byte_to_utf16(found.end)?;
                Some(Span(from as u32, to as u32))
            };
            grown().unwrap_or(span)
        })
        .collect())
}

/// The smallest thing around `selected` that's larger.
fn larger(root: &LinkedNode, text: &str, selected: Range<usize>) -> Option<Range<usize>> {
    let mut found = vec![];
    let mut add = |range: Range<usize>| {
        if range.start <= selected.start && selected.end <= range.end && range != selected {
            found.push(range);
        }
    };
    add(word(text, selected.start));
    add(0..text.len());
    visit(root, text, &selected, &mut add);
    found.into_iter().min_by_key(|range| range.len())
}

/// The word `at` is in or beside.
fn word(text: &str, at: usize) -> Range<usize> {
    let part = |c: &char| c.is_alphanumeric() || matches!(c, '_' | '-' | '\'' | '’');
    let before = text[..at].chars().rev().take_while(part);
    let after = text[at..].chars().take_while(part);
    let start = at - before.map(char::len_utf8).sum::<usize>();
    let end = at + after.map(char::len_utf8).sum::<usize>();
    start..end
}

fn trimmed(text: &str, range: Range<usize>) -> Range<usize> {
    let inner = &text[range.clone()];
    let start = range.start + (inner.len() - inner.trim_start().len());
    start..start.max(range.start + inner.trim_end().len())
}

fn visit(
    node: &LinkedNode,
    text: &str,
    selected: &Range<usize>,
    add: &mut impl FnMut(Range<usize>),
) {
    let range = node.range();
    if range.start > selected.start || range.end < selected.end {
        return;
    }
    match node.kind() {
        // Text comes in pieces that mean nothing: see `word` and `sentences`.
        SyntaxKind::Space | SyntaxKind::Parbreak | SyntaxKind::Text => return,
        // A bracket or a comma on its own isn't anything to select.
        _ if node.children().len() == 0 && !text[range.clone()].contains(char::is_alphanumeric) => {
            return
        }
        SyntaxKind::Markup => {
            // Only the one paragraph that's meant: finding sentences takes a while.
            let around =
                |run: &Range<usize>| run.start <= selected.start && selected.end <= run.end;
            for run in paragraphs(node).into_iter().filter(around) {
                for sentence in sentences(node, text, &run) {
                    add(trimmed(text, sentence));
                }
                add(trimmed(text, run));
            }
            for section in sections(node) {
                add(trimmed(text, section));
            }
        }
        // What's in the parentheses.
        SyntaxKind::Args | SyntaxKind::Array | SyntaxKind::Dict | SyntaxKind::Params => {
            let mut open = None;
            for child in node.children() {
                match child.kind() {
                    SyntaxKind::LeftParen => open = Some(child.range().end),
                    SyntaxKind::RightParen => {
                        if let Some(start) = open {
                            add(trimmed(text, start..child.range().start));
                            add(start - 1..child.range().end);
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    add(trimmed(text, range));
    for child in node.children() {
        visit(&child, text, selected, add);
    }
}

/// What's between blank lines, headings and list items.
fn paragraphs(markup: &LinkedNode) -> Vec<Range<usize>> {
    let mut runs = vec![];
    let mut run: Option<Range<usize>> = None;
    for child in markup.children() {
        let apart = matches!(
            child.kind(),
            SyntaxKind::Parbreak
                | SyntaxKind::Heading
                | SyntaxKind::ListItem
                | SyntaxKind::EnumItem
                | SyntaxKind::TermItem
        );
        if apart {
            runs.extend(run.take());
        } else {
            let start = run.map_or(child.range().start, |run| run.start);
            run = Some(start..child.range().end);
        }
    }
    runs.extend(run);
    runs
}

/// The sentences of a paragraph. One can end only in its own text, not inside of
/// something in it.
fn sentences(markup: &LinkedNode, text: &str, paragraph: &Range<usize>) -> Vec<Range<usize>> {
    let ends = |at: usize| {
        let before = text[..at].trim_end_matches(['"', '\'', '”', '’', '»', ')']);
        let after = text[at..].trim_start();
        before.ends_with(['.', '!', '?', '…'])
            && after.len() < text[at..].len()
            && !after.starts_with(char::is_lowercase)
    };
    let mut from = paragraph.start;
    let mut found = vec![];
    for child in markup.children() {
        let range = child.range();
        let inside = paragraph.start <= range.start && range.end <= paragraph.end;
        if !inside || !matches!(child.kind(), SyntaxKind::Text | SyntaxKind::SmartQuote) {
            continue;
        }
        let after_each = text[range.clone()].char_indices();
        for at in after_each.map(|(i, c)| range.start + i + c.len_utf8()) {
            if ends(at) {
                found.push(from..at);
                from = at;
            }
        }
    }
    found.push(from..paragraph.end);
    found
}

/// Each heading with what's under it.
fn sections(markup: &LinkedNode) -> Vec<Range<usize>> {
    let headings: Vec<(usize, usize)> = markup
        .children()
        .filter(|child| child.kind() == SyntaxKind::Heading)
        .map(|child| {
            let marker = child.children().next();
            (
                child.range().start,
                marker.map_or(1, |mark| mark.range().len()),
            )
        })
        .collect();
    let end = markup.range().end;
    headings
        .iter()
        .enumerate()
        .map(|(i, &(start, depth))| {
            let next = headings[i + 1..].iter().find(|(_, other)| *other <= depth);
            start..next.map_or(end, |next| next.0)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What's selected as it grows from the `|` in `marked`.
    fn steps(marked: &str) -> Vec<String> {
        let at = marked.find('|').unwrap();
        let text = marked.replacen('|', "", 1);
        let start = text[..at].encode_utf16().count() as u32;
        let units: Vec<u16> = text.encode_utf16().collect();
        let mut span = Span(start, start);
        let mut steps = vec![];
        loop {
            let ranges = vec![span];
            let next = grow(GrowArgs {
                text: text.clone(),
                ranges,
            })
            .unwrap()[0];
            if next == span {
                return steps;
            }
            assert!(next.0 <= span.0 && next.1 >= span.1);
            span = next;
            let selected = &units[span.0 as usize..span.1 as usize];
            steps.push(String::from_utf16(selected).unwrap());
        }
    }

    #[test]
    fn prose() {
        assert_eq!(
            steps("= Ü\n\nThe *very b|ig* 😀 dog.\nIt e.g. ran. “Go!” Yes.\n\nMore.\n\n= B"),
            [
                "big",
                "very big",
                "*very big*",
                "The *very big* 😀 dog.",
                "The *very big* 😀 dog.\nIt e.g. ran. “Go!” Yes.",
                "= Ü\n\nThe *very big* 😀 dog.\nIt e.g. ran. “Go!” Yes.\n\nMore.",
                "= Ü\n\nThe *very big* 😀 dog.\nIt e.g. ran. “Go!” Yes.\n\nMore.\n\n= B",
            ]
        );
        let sentence = |marked| steps(marked)[1].clone();
        assert_eq!(
            sentence("A dog. It e.g. r|an 3.5 m. “Go!” Yes."),
            "It e.g. ran 3.5 m."
        );
        assert_eq!(sentence("A dog. It ran. “G|o!” Yes."), "“Go!”");
        assert_eq!(sentence("A dog. It ran. “Go!” Y|es it is"), "Yes it is");
    }

    #[test]
    fn code() {
        assert_eq!(
            steps("#figure(image(\"a.p|ng\", width: 5cm), caption: [A])"),
            [
                "png",
                "\"a.png\"",
                "\"a.png\", width: 5cm",
                "(\"a.png\", width: 5cm)",
                "image(\"a.png\", width: 5cm)",
                "image(\"a.png\", width: 5cm), caption: [A]",
                "(image(\"a.png\", width: 5cm), caption: [A])",
                "figure(image(\"a.png\", width: 5cm), caption: [A])",
                "#figure(image(\"a.png\", width: 5cm), caption: [A])",
            ]
        );
        assert_eq!(
            steps("#let f(a, b) = { a| + b }")[..3],
            ["a", "a + b", "{ a + b }"]
        );
    }

    #[test]
    fn long_documents() {
        let text = "One two. Three four.\n\n".repeat(40_000);
        let at = text.len() as u32 / 2 + 1;
        let start = std::time::Instant::now();
        let ranges = vec![Span(at, at)];
        assert_ne!(grow(GrowArgs { text, ranges }).unwrap()[0], Span(at, at));
        // Far less, unless each paragraph looks at all the others.
        assert!(start.elapsed().as_secs() < 5);
    }

    #[test]
    fn math_and_lists() {
        assert_eq!(steps("$ x^(al|pha + 1) $")[..2], ["alpha", "alpha + 1"]);
        assert_eq!(
            steps("- one tw|o\n  - three\n- four"),
            [
                "two",
                "one two",
                "one two\n  - three",
                "- one two\n  - three",
                "- one two\n  - three\n- four"
            ]
        );
        assert_eq!(steps("|"), Vec::<String>::new());
    }
}
