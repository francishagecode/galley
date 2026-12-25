//! Formatting a document's source, with typstyle.

use serde::{Deserialize, Serialize};
use typst::syntax::Source;
use typstyle_core::{Config, Typstyle, WrapMode};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatArgs {
    text: String,
    /// Only the part of the text around these UTF-16 offsets, if given.
    range: Option<(usize, usize)>,
    /// The widest a line gets, in characters.
    width: usize,
    /// How many spaces a level is indented by.
    indent: usize,
    #[serde(default)]
    wrap: Wrap,
}

/// What happens to the line breaks within a paragraph.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
enum Wrap {
    /// They stay as they are.
    #[default]
    Keep,
    /// Lines are filled up to the width.
    Fill,
    /// Each sentence gets a line, which Git shows changes of best.
    Sentence,
}

/// What takes the place of the text between `from` and `to` (UTF-16).
#[derive(Serialize)]
pub struct Formatted {
    from: usize,
    to: usize,
    text: String,
}

pub fn format(args: FormatArgs) -> Result<Formatted, String> {
    let style = Typstyle::new(Config {
        max_width: args.width,
        tab_spaces: args.indent,
        wrap_mode: match args.wrap {
            Wrap::Keep => WrapMode::None,
            Wrap::Fill => WrapMode::Fill,
            Wrap::Sentence => WrapMode::Sentence,
        },
        ..Config::default()
    });
    let source = Source::detached(args.text);
    let lines = source.lines();
    let utf16 = |at| lines.byte_to_utf16(at).unwrap_or(lines.len_utf16());
    if let Some((from, to)) = args.range {
        let byte = |at| lines.utf16_to_byte(at).unwrap_or(lines.len_bytes());
        let done = style
            .format_source_range(source.clone(), byte(from)..byte(to))
            .map_err(|e| e.to_string())?;
        return Ok(Formatted {
            from: utf16(done.source_range.start),
            to: utf16(done.source_range.end),
            text: done.content,
        });
    }
    let text = style
        .format_source(source.clone())
        .render()
        .map_err(|e| e.to_string())?;
    Ok(Formatted {
        from: 0,
        to: lines.len_utf16(),
        text,
    })
}
