//! Finds text in the sources of many projects, for the projects screen.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::list_project_files;

const SOURCES: [&str; 4] = ["typ", "md", "txt", "bib"];
const MOST_FILES: usize = 40;
const LARGEST: u64 = 2 << 20; // in bytes: more than that is data
const BEFORE: usize = 28; // characters around what's found
const AFTER: usize = 110;

#[derive(Deserialize)]
pub struct Args {
    /// Folders, or lone files. What's found is in this order.
    roots: Vec<String>,
    query: String,
}

/// The first place in a file, and how many there are after it.
#[derive(Serialize)]
pub struct Found {
    root: String,
    path: String,
    rel_path: String,
    /// In UTF-16 units, with every line break as one.
    offset: usize,
    before: String,
    found: String,
    after: String,
    more: usize,
}

pub fn search(args: &Args) -> Vec<Found> {
    let query: Vec<char> = args
        .query
        .trim()
        .chars()
        .flat_map(char::to_lowercase)
        .collect();
    let mut all = Vec::new();
    if query.is_empty() {
        return all;
    }
    for root in &args.roots {
        for (path, rel_path) in sources(root) {
            // Not text, or gone since: nothing to find.
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let text = text.replace("\r\n", "\n");
            if let Some(found) = search_file(&text, &query) {
                all.push(Found {
                    root: root.clone(),
                    path,
                    rel_path,
                    ..found
                });
                if all.len() == MOST_FILES {
                    return all;
                }
            }
        }
    }
    all
}

/// The paths of the texts in `root`, also relative to it.
fn sources(root: &str) -> Vec<(String, String)> {
    let is_source = |path: &str| {
        let extension = Path::new(path).extension().and_then(|e| e.to_str());
        extension.is_some_and(|e| SOURCES.contains(&e.to_lowercase().as_str()))
    };
    match list_project_files(root) {
        Ok(files) => files
            .into_iter()
            .filter(|f| !f.is_dir && f.size <= LARGEST && is_source(&f.path))
            .map(|f| (f.path, f.rel_path))
            .collect(),
        Err(_) if is_source(root) => vec![(root.into(), String::new())],
        Err(_) => Vec::new(),
    }
}

fn search_file(text: &str, query: &[char]) -> Option<Found> {
    let mut places = Vec::new();
    let mut from = 0;
    while let Some((start, end)) = find(text, from, query) {
        places.push((start, end));
        from = end;
    }
    let &(start, end) = places.first()?;
    Some(Found {
        root: String::new(),
        path: String::new(),
        rel_path: String::new(),
        offset: text[..start].encode_utf16().count(),
        before: before(&text[..start]),
        found: on_one_line(&text[start..end]),
        after: after(&text[end..]),
        more: places.len() - 1,
    })
}

/// Where `query`, in lower case, is next, whatever the case it's in there.
fn find(text: &str, from: usize, query: &[char]) -> Option<(usize, usize)> {
    text[from..].char_indices().find_map(|(i, _)| {
        let start = from + i;
        Some((start, start + length_at(&text[start..], query)?))
    })
}

/// How many bytes of `text` are `query`, if it starts with that.
fn length_at(text: &str, query: &[char]) -> Option<usize> {
    let mut rest = query.iter();
    for (i, c) in text.char_indices() {
        for lower in c.to_lowercase() {
            match rest.next() {
                Some(&wanted) if wanted == lower => {}
                Some(_) => return None,
                None => break,
            }
        }
        if rest.len() == 0 {
            return Some(i + c.len_utf8());
        }
    }
    None
}

/// The end of `text`, from a word on.
fn before(text: &str) -> String {
    let paragraph = text.rsplit("\n\n").next().unwrap_or_default();
    let line = on_one_line(paragraph);
    let skipped = line.chars().count().saturating_sub(BEFORE);
    if skipped == 0 {
        return line;
    }
    let end: String = line.chars().skip(skipped).collect();
    match end.split_once(' ') {
        Some((_, words)) if !words.is_empty() => format!("…{words}"),
        _ => format!("…{end}"),
    }
}

fn after(text: &str) -> String {
    let paragraph = text.split("\n\n").next().unwrap_or_default();
    on_one_line(paragraph).chars().take(AFTER).collect()
}

fn on_one_line(text: &str) -> String {
    text.replace(['\n', '\t'], " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn first(text: &str, query: &str) -> Option<(usize, String, usize)> {
        let query: Vec<char> = query.chars().collect();
        let found = search_file(text, &query)?;
        let line = format!("{}[{}]{}", found.before, found.found, found.after);
        Some((found.offset, line, found.more))
    }

    #[test]
    fn finds_text_in_any_case_and_counts_it() {
        let text = "= Über Ölwechsel\n\nDas ÖL ist 🛢 alt.\nMehr Öl.\n\nEnde";
        let (offset, line, more) = first(text, "öl").unwrap();
        assert_eq!((offset, more), (7, 2));
        assert_eq!(line, "= Über [Öl]wechsel");
        assert_eq!(first(text, "alt").unwrap().0, 32);
        assert_eq!(
            first(text, "alt").unwrap().1,
            "Das ÖL ist 🛢 [alt]. Mehr Öl."
        );
        assert!(first(text, "benzin").is_none());
        assert!(first("a", "ab").is_none());
    }

    #[test]
    fn shows_whole_words_before_it() {
        let text = "The harbour master wrote it all down in a book, every night, for years.";
        let (_, line, _) = first(text, "every").unwrap();
        assert_eq!(line, "…it all down in a book, [every] night, for years.");
    }
}
