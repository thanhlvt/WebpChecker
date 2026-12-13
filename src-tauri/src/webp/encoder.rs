use std::ffi::CStr;
use std::os::raw::c_int;
use std::ptr;
use std::slice;

use libwebp_sys::{
    WebPAnimEncoder, WebPAnimEncoderAdd, WebPAnimEncoderAssemble, WebPAnimEncoderDelete,
    WebPAnimEncoderGetError, WebPAnimEncoderNew, WebPAnimEncoderOptions,
    WebPAnimEncoderOptionsInit, WebPConfig, WebPConfigInit, WebPData, WebPDataClear,
    WebPPicture, WebPPictureFree, WebPPictureImportRGBA, WebPPictureInit, WebPValidateConfig,
};
use serde::{Deserialize, Serialize};

use crate::state::FrameData;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncodeOptions {
    pub lossless: bool,
    pub quality: f32,
    pub method: i32,
    pub allow_mixed: bool,
    pub loop_count: u16,
    pub exact: bool,
}

impl Default for EncodeOptions {
    fn default() -> Self {
        Self {
            lossless: true,
            quality: 90.0,
            method: 4,
            allow_mixed: false,
            loop_count: 0,
            exact: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncodeProgress {
    pub current_frame: usize,
    pub total_frames: usize,
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveStats {
    pub path: String,
    pub output_bytes: u64,
    pub original_bytes: Option<u64>,
    pub frame_count: usize,
    pub elapsed_ms: u64,
}

struct AnimEncoderGuard(*mut WebPAnimEncoder);
impl Drop for AnimEncoderGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { WebPAnimEncoderDelete(self.0) };
        }
    }
}

struct PictureGuard(WebPPicture);
impl Drop for PictureGuard {
    fn drop(&mut self) {
        unsafe { WebPPictureFree(&mut self.0) };
    }
}

struct WebPDataGuard(WebPData);
impl Drop for WebPDataGuard {
    fn drop(&mut self) {
        unsafe { WebPDataClear(&mut self.0) };
    }
}

fn read_encoder_error(enc: *mut WebPAnimEncoder) -> String {
    if enc.is_null() {
        return "Null WebPAnimEncoder".to_string();
    }
    let ptr = unsafe { WebPAnimEncoderGetError(enc) };
    if ptr.is_null() {
        return "Unknown WebPAnimEncoder error".to_string();
    }
    unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned()
}

pub fn encode_animated_webp<F>(
    frames: &[FrameData],
    width: u32,
    height: u32,
    options: &EncodeOptions,
    mut on_progress: F,
) -> Result<Vec<u8>, String>
where
    F: FnMut(EncodeProgress),
{
    if frames.is_empty() {
        return Err("Cannot encode an empty timeline (0 frames)".to_string());
    }
    if width == 0 || height == 0 {
        return Err("Canvas dimensions must be non-zero".to_string());
    }
    if !(0.0..=100.0).contains(&options.quality) {
        return Err("Quality must be between 0 and 100".to_string());
    }
    if !(0..=6).contains(&options.method) {
        return Err("Compression method must be between 0 and 6".to_string());
    }

    let expected_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "Canvas dimensions overflow".to_string())?;

    let mut enc_opts: WebPAnimEncoderOptions = unsafe { std::mem::zeroed() };
    if unsafe { WebPAnimEncoderOptionsInit(&mut enc_opts) } == 0 {
        return Err("WebPAnimEncoderOptionsInit failed".to_string());
    }
    enc_opts.anim_params.loop_count = options.loop_count as c_int;
    enc_opts.allow_mixed = if options.allow_mixed { 1 } else { 0 };

    let enc_ptr = unsafe { WebPAnimEncoderNew(width as c_int, height as c_int, &enc_opts) };
    if enc_ptr.is_null() {
        return Err("WebPAnimEncoderNew failed".to_string());
    }
    let _enc_guard = AnimEncoderGuard(enc_ptr);

    let mut config: WebPConfig = unsafe { std::mem::zeroed() };
    if unsafe { WebPConfigInit(&mut config) } == 0 {
        return Err("WebPConfigInit failed".to_string());
    }
    config.lossless = if options.lossless { 1 } else { 0 };
    config.quality = options.quality;
    config.method = options.method as c_int;
    config.exact = if options.exact { 1 } else { 0 };
    config.thread_level = 1;

    if unsafe { WebPValidateConfig(&config) } == 0 {
        return Err("Invalid WebPConfig parameters".to_string());
    }

    let total_frames = frames.len();
    let stride = (width as c_int)
        .checked_mul(4)
        .ok_or_else(|| "Stride overflow".to_string())?;
    let mut timestamp_ms: c_int = 0;

    for (idx, frame) in frames.iter().enumerate() {
        if frame.rgba.len() != expected_len {
            return Err(format!(
                "Frame {} RGBA buffer length mismatch: expected {}, got {}",
                idx,
                expected_len,
                frame.rgba.len()
            ));
        }

        let mut pic: WebPPicture = unsafe { std::mem::zeroed() };
        if unsafe { WebPPictureInit(&mut pic) } == 0 {
            return Err("WebPPictureInit failed".to_string());
        }
        pic.use_argb = 1;
        pic.width = width as c_int;
        pic.height = height as c_int;

        let mut pic_guard = PictureGuard(pic);
        if unsafe { WebPPictureImportRGBA(&mut pic_guard.0, frame.rgba.as_ptr(), stride) } == 0 {
            return Err(format!("WebPPictureImportRGBA failed at frame {idx}"));
        }

        if unsafe { WebPAnimEncoderAdd(enc_ptr, &mut pic_guard.0, timestamp_ms, &config) } == 0 {
            return Err(format!(
                "WebPAnimEncoderAdd failed at frame {idx}: {}",
                read_encoder_error(enc_ptr)
            ));
        }

        let dur = frame.duration_ms.max(1) as i64;
        timestamp_ms = (timestamp_ms as i64)
            .checked_add(dur)
            .and_then(|v| c_int::try_from(v).ok())
            .ok_or_else(|| "Animation total duration overflow".to_string())?;

        on_progress(EncodeProgress {
            current_frame: idx + 1,
            total_frames,
            phase: "encoding".to_string(),
        });
    }

    on_progress(EncodeProgress {
        current_frame: total_frames,
        total_frames,
        phase: "assembling".to_string(),
    });

    if unsafe { WebPAnimEncoderAdd(enc_ptr, ptr::null_mut(), timestamp_ms, ptr::null()) } == 0 {
        return Err(format!(
            "WebPAnimEncoderAdd flush failed: {}",
            read_encoder_error(enc_ptr)
        ));
    }

    let mut out_data: WebPData = unsafe { std::mem::zeroed() };
    if unsafe { WebPAnimEncoderAssemble(enc_ptr, &mut out_data) } == 0 {
        return Err(format!(
            "WebPAnimEncoderAssemble failed: {}",
            read_encoder_error(enc_ptr)
        ));
    }
    let out_guard = WebPDataGuard(out_data);

    let bytes = unsafe { slice::from_raw_parts(out_guard.0.bytes, out_guard.0.size) }.to_vec();
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::webp::decoder::decode_composited_frames;
    use crate::webp::riff_parser::parse_riff;

    #[test]
    fn encodes_and_redecodes_lossless_animated_webp_with_straight_alpha() {
        let mut f0 = vec![0u8; 4 * 4 * 4];
        for px in f0.chunks_exact_mut(4) {
            px.copy_from_slice(&[30, 60, 90, 255]);
        }
        f0[0..4].copy_from_slice(&[210, 120, 40, 128]);
        f0[4..8].copy_from_slice(&[240, 20, 10, 0]);

        let mut f1 = f0.clone();
        f1[8..12].copy_from_slice(&[10, 240, 80, 200]);

        let frames = vec![
            FrameData {
                id: 1,
                rgba: Arc::new(f0),
                duration_ms: 90,
            },
            FrameData {
                id: 2,
                rgba: Arc::new(f1),
                duration_ms: 210,
            },
        ];

        let mut events = Vec::new();
        let options = EncodeOptions {
            lossless: true,
            quality: 90.0,
            method: 4,
            allow_mixed: false,
            loop_count: 5,
            exact: true,
        };

        let bytes = encode_animated_webp(&frames, 4, 4, &options, |p| events.push(p))
            .expect("encode animated webp");
        assert_eq!(events.len(), 3);
        assert_eq!(events.last().unwrap().phase, "assembling");

        let riff = parse_riff(&bytes).expect("parse encoded riff");
        assert!(riff.is_animated);
        assert_eq!(riff.loop_count, 5);
        assert_eq!(riff.anmf_frames.len(), 2);
        assert_eq!(riff.anmf_frames[0].duration_ms, 90);
        assert_eq!(riff.anmf_frames[1].duration_ms, 210);

        let (w, h, decoded) = decode_composited_frames(&bytes, None).expect("re-decode");
        assert_eq!((w, h), (4, 4));
        assert_eq!(decoded.len(), 2);
        assert_eq!(&decoded[0].rgba[0..4], &[210, 120, 40, 128]);
        assert_eq!(&decoded[0].rgba[4..8], &[240, 20, 10, 0]);
        assert_eq!(&decoded[1].rgba[8..12], &[10, 240, 80, 200]);
    }

    #[test]
    fn encodes_lossy_and_allow_mixed_animated_webp() {
        let f0 = vec![180u8; 8 * 8 * 4];
        let mut f1 = vec![40u8; 8 * 8 * 4];
        f1[0..4].copy_from_slice(&[255, 0, 0, 128]);
        let frames = vec![
            FrameData {
                id: 1,
                rgba: Arc::new(f0),
                duration_ms: 100,
            },
            FrameData {
                id: 2,
                rgba: Arc::new(f1),
                duration_ms: 120,
            },
        ];
        let options = EncodeOptions {
            lossless: false,
            quality: 80.0,
            method: 3,
            allow_mixed: true,
            loop_count: 0,
            exact: false,
        };
        let bytes = encode_animated_webp(&frames, 8, 8, &options, |_| {}).expect("lossy encode");
        let riff = parse_riff(&bytes).expect("parse lossy riff");
        assert_eq!(riff.anmf_frames.len(), 2);
    }

    #[test]
    fn rejects_invalid_encode_inputs() {
        let opts = EncodeOptions::default();
        assert!(encode_animated_webp(&[], 4, 4, &opts, |_| {}).is_err());

        let frame = FrameData {
            id: 1,
            rgba: Arc::new(vec![0u8; 4 * 4 * 4]),
            duration_ms: 100,
        };
        let mut bad_q = opts.clone();
        bad_q.quality = 150.0;
        assert!(encode_animated_webp(&[frame.clone()], 4, 4, &bad_q, |_| {}).is_err());

        let mut bad_m = opts;
        bad_m.method = 9;
        assert!(encode_animated_webp(&[frame], 4, 4, &bad_m, |_| {}).is_err());
    }
}
