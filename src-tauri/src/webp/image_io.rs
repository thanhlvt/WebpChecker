use std::io::Cursor;
use std::path::Path;

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum FitMode {
    #[default]
    PadCenter,
    Contain,
    Cover,
    Stretch,
}

pub fn compute_thumbnail_dimensions(src_w: u32, src_h: u32, max_px: u32) -> (u32, u32) {
    if src_w == 0 || src_h == 0 {
        return (1, 1);
    }
    let max_dim = max_px.max(1);
    if src_w <= max_dim && src_h <= max_dim {
        return (src_w, src_h);
    }
    if src_w >= src_h {
        let dst_w = max_dim;
        let dst_h = ((src_h as u64 * max_dim as u64) / src_w as u64).max(1) as u32;
        (dst_w, dst_h)
    } else {
        let dst_h = max_dim;
        let dst_w = ((src_w as u64 * max_dim as u64) / src_h as u64).max(1) as u32;
        (dst_w, dst_h)
    }
}

pub fn encode_rgba_to_png(
    rgba: &[u8],
    width: u32,
    height: u32,
    fast: bool,
) -> Result<Vec<u8>, String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "PNG dimensions overflow".to_string())?;
    if rgba.len() != expected {
        return Err(format!(
            "RGBA length mismatch: expected {expected}, got {}",
            rgba.len()
        ));
    }

    let mut out = Vec::new();
    let compression = if fast {
        CompressionType::Fast
    } else {
        CompressionType::Default
    };
    let filter = if fast {
        PngFilterType::Sub
    } else {
        PngFilterType::Adaptive
    };
    let encoder = PngEncoder::new_with_quality(Cursor::new(&mut out), compression, filter);
    encoder
        .write_image(rgba, width, height, ExtendedColorType::Rgba8)
        .map_err(|e| format!("Failed to encode PNG: {e}"))?;
    Ok(out)
}

pub fn export_rgba_to_png_file(
    rgba: &[u8],
    width: u32,
    height: u32,
    path: &Path,
) -> Result<(), String> {
    let png_bytes = encode_rgba_to_png(rgba, width, height, false)?;
    std::fs::write(path, png_bytes)
        .map_err(|e| format!("Failed to write PNG '{}': {e}", path.display()))
}

fn resize_rgba_lanczos3(
    src_rgba: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, String> {
    if src_w == dst_w && src_h == dst_h {
        return Ok(src_rgba.to_vec());
    }
    let src_img = ImageRef::new(src_w, src_h, src_rgba, PixelType::U8x4)
        .map_err(|e| format!("Invalid source image buffer: {e}"))?;
    let mut dst_img = Image::new(dst_w, dst_h, PixelType::U8x4);
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3));
    let mut resizer = Resizer::new();
    resizer
        .resize(&src_img, &mut dst_img, &options)
        .map_err(|e| format!("Image resize failed: {e}"))?;
    Ok(dst_img.into_vec())
}

pub fn fit_rgba_to_canvas(
    src_rgba: &[u8],
    src_w: u32,
    src_h: u32,
    canvas_w: u32,
    canvas_h: u32,
    fit_mode: FitMode,
) -> Result<Vec<u8>, String> {
    if src_w == 0 || src_h == 0 || canvas_w == 0 || canvas_h == 0 {
        return Err("Image and canvas dimensions must be non-zero".to_string());
    }
    let expected = (src_w as usize) * (src_h as usize) * 4;
    if src_rgba.len() != expected {
        return Err("Source RGBA buffer length mismatch".to_string());
    }
    if src_w == canvas_w && src_h == canvas_h {
        return Ok(src_rgba.to_vec());
    }

    match fit_mode {
        FitMode::Stretch => resize_rgba_lanczos3(src_rgba, src_w, src_h, canvas_w, canvas_h),
        FitMode::PadCenter => Ok(blit_centered(src_rgba, src_w, src_h, canvas_w, canvas_h)),
        FitMode::Contain => {
            let scale = (canvas_w as f64 / src_w as f64).min(canvas_h as f64 / src_h as f64);
            let dst_w = ((src_w as f64 * scale).round() as u32).max(1).min(canvas_w);
            let dst_h = ((src_h as f64 * scale).round() as u32).max(1).min(canvas_h);
            let resized = resize_rgba_lanczos3(src_rgba, src_w, src_h, dst_w, dst_h)?;
            Ok(blit_centered(&resized, dst_w, dst_h, canvas_w, canvas_h))
        }
        FitMode::Cover => {
            let scale = (canvas_w as f64 / src_w as f64).max(canvas_h as f64 / src_h as f64);
            let dst_w = ((src_w as f64 * scale).round() as u32).max(canvas_w);
            let dst_h = ((src_h as f64 * scale).round() as u32).max(canvas_h);
            let resized = resize_rgba_lanczos3(src_rgba, src_w, src_h, dst_w, dst_h)?;
            Ok(blit_centered(&resized, dst_w, dst_h, canvas_w, canvas_h))
        }
    }
}

fn blit_centered(
    src_rgba: &[u8],
    src_w: u32,
    src_h: u32,
    canvas_w: u32,
    canvas_h: u32,
) -> Vec<u8> {
    let mut canvas = vec![0u8; (canvas_w as usize) * (canvas_h as usize) * 4];

    let (src_x0, dst_x0, copy_w) = if src_w <= canvas_w {
        (0u32, (canvas_w - src_w) / 2, src_w)
    } else {
        ((src_w - canvas_w) / 2, 0u32, canvas_w)
    };
    let (src_y0, dst_y0, copy_h) = if src_h <= canvas_h {
        (0u32, (canvas_h - src_h) / 2, src_h)
    } else {
        ((src_h - canvas_h) / 2, 0u32, canvas_h)
    };

    let row_bytes = (copy_w as usize) * 4;
    for row in 0..copy_h {
        let s_off = (((src_y0 + row) * src_w + src_x0) as usize) * 4;
        let d_off = (((dst_y0 + row) * canvas_w + dst_x0) as usize) * 4;
        canvas[d_off..d_off + row_bytes].copy_from_slice(&src_rgba[s_off..s_off + row_bytes]);
    }
    canvas
}

pub fn import_image_to_canvas_rgba(
    img_path: &Path,
    canvas_w: u32,
    canvas_h: u32,
    fit_mode: FitMode,
) -> Result<Vec<u8>, String> {
    let dyn_img = image::open(img_path)
        .map_err(|e| format!("Failed to open image '{}': {e}", img_path.display()))?;
    let rgba_img = dyn_img.to_rgba8();
    let (src_w, src_h) = rgba_img.dimensions();
    fit_rgba_to_canvas(rgba_img.as_raw(), src_w, src_h, canvas_w, canvas_h, fit_mode)
}

pub fn generate_thumbnail_png(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    max_px: u32,
) -> Result<Vec<u8>, String> {
    if src_w == 0 || src_h == 0 {
        return Err("Cannot generate thumbnail for empty image".to_string());
    }
    let (dst_w, dst_h) = compute_thumbnail_dimensions(src_w, src_h, max_px);
    if dst_w == src_w && dst_h == src_h {
        return encode_rgba_to_png(rgba, src_w, src_h, true);
    }

    let resized = resize_rgba_lanczos3(rgba, src_w, src_h, dst_w, dst_h)?;
    encode_rgba_to_png(&resized, dst_w, dst_h, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::GenericImageView;

    #[test]
    fn computes_aspect_preserving_thumbnail_dimensions() {
        assert_eq!(compute_thumbnail_dimensions(200, 100, 96), (96, 48));
        assert_eq!(compute_thumbnail_dimensions(100, 200, 96), (48, 96));
        assert_eq!(compute_thumbnail_dimensions(64, 32, 96), (64, 32));
        assert_eq!(compute_thumbnail_dimensions(1000, 1, 96), (96, 1));
    }

    #[test]
    fn generates_valid_alpha_preserving_png_thumbnail() {
        let mut rgba = vec![0u8; 200 * 100 * 4];
        for px in rgba.chunks_exact_mut(4) {
            px.copy_from_slice(&[220, 80, 40, 160]);
        }

        let png_bytes = generate_thumbnail_png(&rgba, 200, 100, 96).expect("thumbnail png");
        assert_eq!(&png_bytes[0..8], b"\x89PNG\r\n\x1a\n");

        let decoded = image::load_from_memory(&png_bytes).expect("decode generated png");
        assert_eq!(decoded.dimensions(), (96, 48));
        let rgba_img = decoded.to_rgba8();
        let center = rgba_img.get_pixel(48, 24);
        assert_eq!(center.0[3], 160);
    }

    #[test]
    fn export_and_reimport_png_preserves_straight_alpha() {
        let mut temp_path = std::env::temp_dir();
        temp_path.push(format!("webp_checker_test_{}.png", std::process::id()));

        let mut rgba = vec![0u8; 4 * 4 * 4];
        rgba[0..4].copy_from_slice(&[200, 100, 50, 128]);
        rgba[4..8].copy_from_slice(&[10, 20, 30, 0]);

        export_rgba_to_png_file(&rgba, 4, 4, &temp_path).expect("export png");
        let reimported =
            import_image_to_canvas_rgba(&temp_path, 4, 4, FitMode::PadCenter).expect("reimport");
        let _ = std::fs::remove_file(&temp_path);

        assert_eq!(&reimported[0..4], &[200, 100, 50, 128]);
        assert_eq!(&reimported[4..8], &[10, 20, 30, 0]);
    }

    #[test]
    fn fit_modes_produce_expected_canvas_layout() {
        // 2x2 solid red (255,0,0,255) onto 4x4 canvas
        let mut src = vec![0u8; 2 * 2 * 4];
        for px in src.chunks_exact_mut(4) {
            px.copy_from_slice(&[255, 0, 0, 255]);
        }

        let pad = fit_rgba_to_canvas(&src, 2, 2, 4, 4, FitMode::PadCenter).unwrap();
        assert_eq!(pad.len(), 4 * 4 * 4);
        // Top-left corner (0,0) should be transparent padding, center (1,1) should be red
        assert_eq!(&pad[0..4], &[0, 0, 0, 0]);
        assert_eq!(&pad[(4 + 1) * 4..(4 + 1) * 4 + 4], &[255, 0, 0, 255]);

        // Contain 4x2 onto 4x4 => scaled 4x2 centered vertically (y=1..3)
        let mut wide = vec![0u8; 4 * 2 * 4];
        for px in wide.chunks_exact_mut(4) {
            px.copy_from_slice(&[0, 255, 0, 255]);
        }
        let contain = fit_rgba_to_canvas(&wide, 4, 2, 4, 4, FitMode::Contain).unwrap();
        assert_eq!(&contain[0..4], &[0, 0, 0, 0]);
        assert_eq!(&contain[4 * 4..4 * 4 + 4], &[0, 255, 0, 255]);

        // Cover 4x2 onto 4x4 => scaled 8x4, cropped center 4x4 => all opaque green
        let cover = fit_rgba_to_canvas(&wide, 4, 2, 4, 4, FitMode::Cover).unwrap();
        assert_eq!(&cover[0..4], &[0, 255, 0, 255]);

        // Stretch 2x2 onto 4x4 => all opaque red
        let stretch = fit_rgba_to_canvas(&src, 2, 2, 4, 4, FitMode::Stretch).unwrap();
        assert_eq!(&stretch[0..4], &[255, 0, 0, 255]);
    }
}
