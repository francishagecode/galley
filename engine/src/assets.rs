//! Thumbnails of a project's images, for the resources panel: PNG, JPEG, GIF
//! and WebP files are decoded and scaled down directly, SVGs are drawn by
//! Typst's own renderer and PDFs by the one Typst uses for PDF images, so every
//! format a document can show gets a thumbnail.

use std::io::Cursor;
use std::path::Path;

use image::{DynamicImage, ImageDecoder, ImageReader};
use typst::foundations::{Bytes, Content, Smart};
use typst::layout::{Abs, Frame, FrameItem, Point, Sides, Size};
use typst::syntax::Span;
use typst::visualize::{Image, SvgImage};
use typst_layout::Page;
use typst_render::RenderOptions;
use typst_utils::Scalar;

use crate::raster::encode_png;

/// The largest thumbnail, in pixels on its longer side.
pub const MAX_THUMBNAIL: u32 = 2048;

/// Renders the image file at `path` to fit in `size`×`size` pixels (never
/// scaled up past its own size), as PNG. `None` when it isn't an image Typst
/// can show.
pub fn thumbnail_png(path: &Path, size: u32) -> Option<Vec<u8>> {
    let size = size.clamp(16, MAX_THUMBNAIL);
    let data = std::fs::read(path).ok()?;
    if is_pdf(&data) {
        return pdf_thumbnail(data, size);
    }
    if is_svg(&data) {
        return svg_thumbnail(data, size);
    }
    raster_thumbnail(&data, size)
}

fn raster_thumbnail(data: &[u8], size: u32) -> Option<Vec<u8>> {
    let mut decoder = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .ok()?
        .into_decoder()
        .ok()?;
    // Photos straight off a camera are often stored sideways, with the turn
    // they need in their metadata; Typst applies it, so the thumbnail must too.
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    if image.width().max(image.height()) > size {
        image = image.thumbnail(size, size);
    }
    let rgba = image.to_rgba8();
    encode_straight_png(rgba.width(), rgba.height(), rgba.as_raw())
}

fn svg_thumbnail(data: Vec<u8>, size: u32) -> Option<Vec<u8>> {
    let image = Image::plain(SvgImage::new(Bytes::new(data)).ok()?);
    let (w, h) = (image.width(), image.height());
    if !(w > 0.0 && h > 0.0) {
        return None;
    }
    let scale = (f64::from(size) / w.max(h)).min(1.0);
    let frame_size = Size::new(Abs::pt(w * scale), Abs::pt(h * scale));
    let mut frame = Frame::soft(frame_size);
    frame.push(
        Point::zero(),
        FrameItem::Image(image, frame_size, Span::detached()),
    );
    let page = Page {
        frame,
        bleed: Sides::splat(Abs::zero()),
        fill: Smart::Custom(None),
        numbering: None,
        supplement: Content::empty(),
        number: 1,
    };
    let pixmap = typst_render::render(
        &page,
        &RenderOptions {
            pixel_per_pt: Scalar::new(1.0),
            render_bleed: false,
        },
    );
    encode_png(pixmap.width(), pixmap.height(), pixmap.data())
}

fn pdf_thumbnail(data: Vec<u8>, size: u32) -> Option<Vec<u8>> {
    let pdf = hayro::hayro_syntax::Pdf::new(data).ok()?;
    let page = pdf.pages().first()?;
    let (w, h) = page.render_dimensions();
    if !(w > 0.0 && h > 0.0) {
        return None;
    }
    let scale = (size as f32 / w.max(h)).min(4.0);
    let pixmap = hayro::render(
        page,
        &hayro::RenderCache::new(),
        &hayro::hayro_interpret::InterpreterSettings::default(),
        &hayro::RenderSettings {
            x_scale: scale,
            y_scale: scale,
            // PDF pages are paper: white unless they say otherwise.
            bg_color: hayro::vello_cpu::color::palette::css::WHITE,
            ..Default::default()
        },
    );
    encode_png(
        u32::from(pixmap.width()),
        u32::from(pixmap.height()),
        pixmap.data_as_u8_slice(),
    )
}

/// Whether the data looks like a PDF file (as Typst decides).
fn is_pdf(data: &[u8]) -> bool {
    let head = &data[..data.len().min(2048)];
    head.windows(5).any(|w| w == b"%PDF-")
}

/// Whether the data looks like an SVG or a compressed SVG (as Typst decides).
fn is_svg(data: &[u8]) -> bool {
    if data.starts_with(&[0x1f, 0x8b]) {
        return true;
    }
    let head = &data[..data.len().min(2048)];
    let ns = b"http://www.w3.org/2000/svg";
    head.windows(ns.len()).any(|w| w == ns)
}

/// Encodes straight (not premultiplied) RGBA pixels as PNG, dropping the
/// alpha channel when every pixel is opaque.
fn encode_straight_png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let opaque = rgba.chunks_exact(4).all(|p| p[3] == 255);
    let (color, pixels): (png::ColorType, Vec<u8>) = if opaque {
        let pixels = rgba
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        (png::ColorType::Rgb, pixels)
    } else {
        (png::ColorType::Rgba, rgba.to_vec())
    };
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(color);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder
        .write_header()
        .ok()?
        .write_image_data(&pixels)
        .ok()?;
    Some(png)
}
