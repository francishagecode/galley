//! Writing a compiled document to PDF, SVG, PNG or HTML files, or a bundle
//! (several documents and assets from one project) to a folder.

use std::path::{Path, PathBuf};

use chrono::{Datelike, Timelike};
use rayon::prelude::*;
use serde::Serialize;
use typst::diag::{bail, At, SourceDiagnostic, SourceResult, StrResult};
use typst::foundations::{Datetime, Smart};
use typst::syntax::Span;
use typst::{World, WorldExt};
use typst_bundle::{Bundle, BundleOptions};
use typst_html::{HtmlDocument, HtmlOptions};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};
use typst_render::RenderOptions;
use typst_svg::SvgOptions;
use typst_utils::Scalar;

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
            let accessible = [
                (PdfStandard::A_1a, "PDF/A-1a"),
                (PdfStandard::A_2a, "PDF/A-2a"),
                (PdfStandard::A_3a, "PDF/A-3a"),
                (PdfStandard::Ua_1, "PDF/UA-1"),
            ];
            for (standard, name) in accessible {
                if self.pdf_standards.contains(&standard) {
                    bail!("a {name} document must be tagged");
                }
            }
        }
        Ok(PdfOptions {
            ident: Smart::Auto,
            creator: Smart::Auto,
            timestamp: now(),
            page_ranges: None,
            standards,
            tagged: self.pdf_tagged,
            pretty: self.pretty,
        })
    }
}

#[derive(Serialize)]
pub struct ExportResult {
    files: Vec<String>,
}

/// PDF, SVG or PNG. SVG and PNG write a file per page (numbered when there's
/// more than one).
pub fn paged(doc: &PagedDocument, request: &Request) -> SourceResult<ExportResult> {
    let base = Path::new(&request.path);
    let pages = doc.pages();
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
            let paths = page_output_paths(base, pages.len(), "svg");
            pages.par_iter().zip(&paths).try_for_each(|(page, out)| {
                write(out, typst_svg::svg(page, &options).as_bytes())
            })?;
            Ok(result(paths))
        }
        "png" => {
            let options = request.png();
            let paths = page_output_paths(base, pages.len(), "png");
            pages.par_iter().zip(&paths).try_for_each(|(page, out)| {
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

fn page_output_paths(base: &Path, count: usize, ext: &str) -> Vec<PathBuf> {
    if count <= 1 {
        return vec![base.with_extension(ext)];
    }
    let parent = base.parent().unwrap_or_else(|| Path::new("."));
    let stem = base.file_stem().and_then(|s| s.to_str()).unwrap_or("page");
    let width = (count as f64).log10().floor() as usize + 1;
    (0..count)
        .map(|i| parent.join(format!("{stem}-{:0width$}.{ext}", i + 1, width = width)))
        .collect()
}
