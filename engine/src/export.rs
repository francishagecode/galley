//! Writing a compiled document to PDF, SVG, PNG or HTML files, or a bundle
//! (several documents and assets from one project) to a folder.

use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};

use chrono::{Datelike, Timelike};
use rayon::prelude::*;
use serde::Serialize;
use typst::diag::{bail, At, SourceDiagnostic, SourceResult, StrResult};
use typst::foundations::{Datetime, Smart};
use typst::layout::PageRanges;
use typst::syntax::Span;
use typst::{World, WorldExt};
use typst_bundle::{Bundle, BundleOptions};
use typst_html::{HtmlDocument, HtmlOptions};
use typst_layout::{Page, PagedDocument};
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};
use typst_render::RenderOptions;
use typst_svg::SvgOptions;
use typst_utils::Scalar;

/// The standards for accessible documents, which have to be tagged.
const TAGGED_STANDARDS: [(PdfStandard, &str); 4] = [
    (PdfStandard::A_1a, "PDF/A-1a"),
    (PdfStandard::A_2a, "PDF/A-2a"),
    (PdfStandard::A_3a, "PDF/A-3a"),
    (PdfStandard::Ua_1, "PDF/UA-1"),
];

pub struct Request {
    /// Lowercase: pdf, svg, png, html or bundle.
    pub format: String,
    /// The file to write; for a bundle, the folder to write it into.
    pub path: String,
    /// PNG only (also PNGs in a bundle).
    pub ppi: Option<f32>,
    /// PDF versions and conformance levels (PDF/A, PDF/UA) to target.
    pub pdf_standards: Vec<PdfStandard>,
    /// Whether to write a tagged (accessible) PDF. Typst does by default.
    pub pdf_tagged: bool,
    /// Format HTML, SVG and PDF output for humans rather than minifying it.
    pub pretty: bool,
    /// The pages to write (PDF, SVG and PNG), like "1-3, 5, 8-"; all when `None`.
    pub pages: Option<String>,
}

impl Request {
    fn html(&self) -> HtmlOptions {
        HtmlOptions {
            pretty: self.pretty,
        }
    }

    fn svg(&self) -> SvgOptions {
        SvgOptions {
            render_bleed: false,
            pretty: self.pretty,
        }
    }

    fn png(&self) -> RenderOptions {
        RenderOptions {
            pixel_per_pt: Scalar::new(f64::from(self.ppi.unwrap_or(144.0).max(24.0)) / 72.0),
            render_bleed: false,
        }
    }

    fn pdf(&self) -> StrResult<PdfOptions> {
        let standards = PdfStandards::new(&self.pdf_standards).map_err(|e| e.message().clone())?;
        if !self.pdf_tagged {
            for (standard, name) in TAGGED_STANDARDS {
                if self.pdf_standards.contains(&standard) {
                    bail!("a {name} document must be tagged");
                }
            }
        }
        // Typst can't tag part of a document, as its structure is the whole one's.
        let page_ranges = self.pages.as_deref().map(parse_pages).transpose()?;
        let tagged = |standard| TAGGED_STANDARDS.iter().any(|(s, _)| s == standard);
        if page_ranges.is_some() && self.pdf_standards.iter().any(tagged) {
            bail!("an accessible PDF has to have all of the document's pages");
        }
        Ok(PdfOptions {
            ident: Smart::Auto,
            creator: Smart::Auto,
            timestamp: now(),
            tagged: self.pdf_tagged && page_ranges.is_none(),
            page_ranges,
            standards,
            pretty: self.pretty,
        })
    }
}

/// Reads "1-3, 5, 8-": pages and ranges of them, counting from 1, where a range
/// without an end goes on to the last page.
fn parse_pages(text: &str) -> StrResult<PageRanges> {
    let number = |part: &str| -> StrResult<Option<NonZeroUsize>> {
        match part.trim() {
            "" => Ok(None),
            part => match part.parse() {
                Ok(n) => Ok(Some(n)),
                Err(_) => bail!("\"{part}\" isn't a page number"),
            },
        }
    };
    let mut ranges = vec![];
    for part in text.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        // Ranges pasted from a text may have an en dash.
        let (start, end) = match part.split_once(['-', '–']) {
            Some((start, end)) => (number(start)?, number(end)?),
            None => (number(part)?, number(part)?),
        };
        if let (Some(start), Some(end)) = (start, end) {
            if start > end {
                bail!("the pages {part} are the wrong way round");
            }
        }
        ranges.push(start..=end);
    }
    Ok(PageRanges::new(ranges))
}

/// The pages of `doc` to export, with their indices.
fn chosen_pages<'a>(
    doc: &'a PagedDocument,
    request: &Request,
) -> StrResult<Vec<(usize, &'a Page)>> {
    let ranges = request.pages.as_deref().map(parse_pages).transpose()?;
    let pages: Vec<_> = (doc.pages().iter().enumerate())
        .filter(|(i, _)| ranges.as_ref().is_none_or(|r| r.includes_page_index(*i)))
        .collect();
    if pages.is_empty() {
        let count = doc.pages().len();
        let s = if count == 1 { "" } else { "s" };
        bail!("the document has {count} page{s}, and none of them were chosen");
    }
    Ok(pages)
}

#[derive(Serialize)]
pub struct ExportResult {
    files: Vec<String>,
}

/// PDF, SVG or PNG. SVG and PNG write a file per page (numbered when there's
/// more than one).
pub fn paged(doc: &PagedDocument, request: &Request) -> SourceResult<ExportResult> {
    let base = Path::new(&request.path);
    let pages = chosen_pages(doc, request).at(Span::detached())?;
    let last = doc.pages().len();
    match request.format.as_str() {
        "pdf" => {
            let options = request.pdf().at(Span::detached())?;
            let buf = typst_pdf::pdf(doc, &options)?;
            let out = base.with_extension("pdf");
            write(&out, &buf)?;
            Ok(result([out]))
        }
        "svg" => {
            let options = request.svg();
            let paths = page_output_paths(base, &pages, last, "svg");
            pages
                .par_iter()
                .zip(&paths)
                .try_for_each(|((_, page), out)| {
                    write(out, typst_svg::svg(page, &options).as_bytes())
                })?;
            Ok(result(paths))
        }
        "png" => {
            let options = request.png();
            let paths = page_output_paths(base, &pages, last, "png");
            pages
                .par_iter()
                .zip(&paths)
                .try_for_each(|((_, page), out)| {
                    let png = typst_render::render(page, &options)
                        .encode_png()
                        .map_err(|e| e.to_string())
                        .at(Span::detached())?;
                    write(out, &png)
                })?;
            Ok(result(paths))
        }
        other => bail!(Span::detached(), "unsupported export format: {other}"),
    }
}

pub fn html(doc: &HtmlDocument, request: &Request) -> SourceResult<ExportResult> {
    let html = typst_html::html(doc, &request.html())?;
    let out = Path::new(&request.path).with_extension("html");
    write(&out, html.as_bytes())?;
    Ok(result([out]))
}

/// Writes every document and asset of a bundle under the folder `request.path`.
pub fn bundle(bundle: &Bundle, request: &Request) -> SourceResult<ExportResult> {
    let options = BundleOptions {
        html: request.html(),
        pdf: request.pdf().at(Span::detached())?,
        png: request.png(),
        svg: request.svg(),
    };
    let fs = typst_bundle::export(bundle, &options)?;
    if fs.is_empty() {
        bail!(
            Span::detached(),
            "the project declares nothing to bundle";
            hint: "add #document(\"name.pdf\")[…] or #asset(…) for each file to write"
        );
    }
    let root = Path::new(&request.path);
    let paths = fs
        .par_iter()
        .map(|(vpath, data)| {
            let out = vpath
                .realize(root)
                .map_err(|e| format!("can't write {}: {e}", vpath.get_with_slash()))
                .at(Span::detached())?;
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("can't create {}: {e}", parent.display()))
                    .at(Span::detached())?;
            }
            write(&out, data)?;
            Ok(out)
        })
        .collect::<SourceResult<Vec<_>>>()?;
    Ok(result(paths))
}

/// Describes errors for the user, each with the place in the source it points
/// at when there is one (`main.typ:12:3: error: …`).
pub fn format_diags(world: &dyn World, diags: &[SourceDiagnostic]) -> String {
    let mut msg = String::new();
    for d in diags {
        let label = match d.severity {
            typst::diag::Severity::Error => "error",
            typst::diag::Severity::Warning => "warning",
        };
        if let Some(place) = place(world, d) {
            msg.push_str(&format!("{place}: "));
        }
        msg.push_str(&format!("{label}: {}\n", d.message));
        for hint in &d.hints {
            msg.push_str(&format!("  hint: {}\n", hint.v));
        }
    }
    msg
}

fn place(world: &dyn World, d: &SourceDiagnostic) -> Option<String> {
    let id = d.span.id()?;
    let name = match id.root() {
        typst::syntax::VirtualRoot::Package(spec) => {
            format!("{spec}{}", id.vpath().get_with_slash())
        }
        typst::syntax::VirtualRoot::Project => id.vpath().get_without_slash().to_string(),
    };
    let Some(start) = world.range(d.span).map(|r| r.start) else {
        return Some(name);
    };
    let Some((line, column)) = world
        .source(id)
        .ok()
        .and_then(|source| source.lines().byte_to_line_column(start))
    else {
        return Some(name);
    };
    Some(format!("{name}:{}:{}", line + 1, column + 1))
}

fn write(path: &Path, data: &[u8]) -> SourceResult<()> {
    std::fs::write(path, data)
        .map_err(|e| format!("can't write {}: {e}", path.display()))
        .at(Span::detached())
}

/// The current local time, for the PDF's creation date (as the Typst CLI does).
fn now() -> Option<Timestamp> {
    let local = chrono::Local::now();
    let datetime = Datetime::from_ymd_hms(
        local.year(),
        local.month().try_into().ok()?,
        local.day().try_into().ok()?,
        local.hour().try_into().ok()?,
        local.minute().try_into().ok()?,
        local.second().try_into().ok()?,
    )?;
    Timestamp::new_local(datetime, local.offset().local_minus_utc() / 60)
}

fn result(paths: impl IntoIterator<Item = PathBuf>) -> ExportResult {
    ExportResult {
        files: paths
            .into_iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
    }
}

/// Where to write each of `pages`, numbered as in the document of `last` pages
/// unless there's only one of them.
fn page_output_paths(
    base: &Path,
    pages: &[(usize, &Page)],
    last: usize,
    ext: &str,
) -> Vec<PathBuf> {
    if pages.len() <= 1 {
        return vec![base.with_extension(ext)];
    }
    let parent = base.parent().unwrap_or_else(|| Path::new("."));
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("page");
    let width = last.to_string().len();
    pages
        .iter()
        .map(|(i, _)| parent.join(format!("{stem}-{:0width$}.{ext}", i + 1)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_page_ranges() {
        let pages = |text: &str| -> Vec<usize> {
            let ranges = parse_pages(text).unwrap();
            (1..=10)
                .filter(|n| ranges.includes_page_index(n - 1))
                .collect()
        };
        assert_eq!(pages("1-3, 5,8-"), [1, 2, 3, 5, 8, 9, 10]);
        assert_eq!(pages("-2, 4\u{2013}5"), [1, 2, 4, 5]);
        assert_eq!(pages("7"), [7]);
        assert_eq!(pages(" , 2 ,"), [2]);
        assert!(parse_pages("0").is_err());
        assert!(parse_pages("two").is_err());
        assert!(parse_pages("5-3").is_err());
    }
}
