//! Preview page images: the pages of recent compiles, rasterized on demand and
//! encoded as PNG for the `galley-page:` protocol.

use std::borrow::Cow;
use std::collections::HashMap;

use typst_layout::Page;
use typst_render::RenderOptions;
use typst_utils::Scalar;

/// Pages of the last two compiles by content hash. The previous compile's
/// pages are kept so image requests that race a newer compile still resolve.
#[derive(Default)]
pub struct PageStore {
    current: HashMap<String, Page>,
    previous: HashMap<String, Page>,
}

impl PageStore {
    pub fn replace(&mut self, pages: HashMap<String, Page>) {
        self.previous = std::mem::replace(&mut self.current, pages);
    }

    pub fn get(&self, hash: &str) -> Option<Page> {
        self.current
            .get(hash)
            .or_else(|| self.previous.get(hash))
            .cloned()
    }
}

/// Parses `<hash>-<width>.png` into the page hash and a pixel width.
pub fn parse_name(name: &str) -> Option<(&str, u32)> {
    let (hash, width) = name.strip_suffix(".png")?.rsplit_once('-')?;
    let width: u32 = width.parse().ok().filter(|w| (1..=16384).contains(w))?;
    Some((hash, width))
}

/// Renders `page` `width` device pixels wide and encodes it as PNG.
pub fn render_png(page: &Page, width: u32) -> Option<Vec<u8>> {
    let options = RenderOptions {
        pixel_per_pt: Scalar::new(f64::from(width) / page.frame.width().to_pt()),
        render_bleed: false,
    };
    let pixmap = typst_render::render(page, &options);
    encode_png(pixmap.width(), pixmap.height(), pixmap.data())
}

/// Encodes premultiplied RGBA pixels as PNG, in the smallest color type that
/// holds them exactly. Most pages are opaque, and black text on white is
/// grayscale, which encodes several times faster than RGBA and makes smaller
/// files. Uses the fastest encoder settings: compressing harder took 5-6x as
/// long as rendering the page, and these images never leave the machine.
pub(crate) fn encode_png(width: u32, height: u32, data: &[u8]) -> Option<Vec<u8>> {
    let (mut opaque, mut gray) = (true, true);
    for p in data.chunks_exact(4) {
        if p[3] != 255 {
            opaque = false;
            break;
        }
        gray &= p[0] == p[1] && p[1] == p[2];
    }

    let (color, pixels): (png::ColorType, Cow<[u8]>) = if opaque && gray {
        let pixels = data.chunks_exact(4).map(|p| p[0]).collect();
        (png::ColorType::Grayscale, Cow::Owned(pixels))
    } else if opaque {
        // Premultiplied and straight alpha agree when alpha is 255.
        let pixels = data
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        (png::ColorType::Rgb, Cow::Owned(pixels))
    } else {
        let mut pixels = Vec::with_capacity(data.len());
        for p in data.chunks_exact(4) {
            let c =
                tiny_skia::PremultipliedColorU8::from_rgba(p[0], p[1], p[2], p[3])?.demultiply();
            pixels.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
        }
        (png::ColorType::Rgba, Cow::Owned(pixels))
    };

    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(color);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fastest);
    encoder
        .write_header()
        .ok()?
        .write_image_data(&pixels)
        .ok()?;
    Some(png)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(png: &[u8]) -> (png::ColorType, Vec<u8>) {
        let mut reader = png::Decoder::new(std::io::Cursor::new(png))
            .read_info()
            .unwrap();
        let mut buf = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut buf).unwrap();
        buf.truncate(info.buffer_size());
        (info.color_type, buf)
    }

    #[test]
    fn picks_the_smallest_exact_color_type() {
        let gray = [10, 10, 10, 255, 200, 200, 200, 255];
        assert_eq!(
            decode(&encode_png(2, 1, &gray).unwrap()),
            (png::ColorType::Grayscale, vec![10, 200])
        );

        let color = [255, 0, 0, 255, 0, 0, 255, 255];
        assert_eq!(
            decode(&encode_png(2, 1, &color).unwrap()),
            (png::ColorType::Rgb, vec![255, 0, 0, 0, 0, 255])
        );

        // Half-transparent white, premultiplied: (128,128,128,128) → (255,255,255,128).
        let clear = [128, 128, 128, 128, 0, 0, 0, 0];
        let (color, pixels) = decode(&encode_png(2, 1, &clear).unwrap());
        assert_eq!(color, png::ColorType::Rgba);
        assert_eq!(&pixels[3..4], &[128]);
        assert!(pixels[0] >= 254);
    }
}
