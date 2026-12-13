use std::num::NonZeroUsize;
use std::os::raw::{c_int, c_void};
use std::path::Path;
use std::ptr;
use std::slice;
use std::sync::Arc;

use libwebp_sys::{
    WebPAnimDecoder, WebPAnimDecoderDelete, WebPAnimDecoderGetInfo, WebPAnimDecoderGetNext,
    WebPAnimDecoderHasMoreFrames, WebPAnimDecoderNew, WebPAnimDecoderOptions,
    WebPAnimDecoderOptionsInit, WebPAnimInfo, WebPData, WebPDecodeRGBA, WebPDemux,
    WebPDemuxDelete, WebPDemuxGetFrame, WebPDemuxReleaseIterator, WebPDemuxer, WebPFree,
    WebPIterator, ALPHA_FLAG, MODE_RGBA,
};
use lru::LruCache;
use memmap2::Mmap;

pub const DEFAULT_CACHE_SOFT_LIMIT_BYTES: usize = 128 * 1024 * 1024;
pub const DEFAULT_CACHE_CAPACITY: usize = 128;

#[derive(Debug, Clone)]
enum CachedPayload {
    Raw(Arc<Vec<u8>>),
    Compressed {
        compressed: Vec<u8>,
        uncompressed_len: usize,
    },
}

pub struct FrameCache {
    entries: LruCache<(u64, bool), CachedPayload>,
    raw_bytes_total: usize,
    soft_limit_bytes: usize,
}

impl FrameCache {
    pub fn new(capacity: usize, soft_limit_bytes: usize) -> Self {
        let cap = NonZeroUsize::new(capacity.max(1)).expect("non-zero capacity");
        Self {
            entries: LruCache::new(cap),
            raw_bytes_total: 0,
            soft_limit_bytes,
        }
    }

    pub fn get(&mut self, frame_id: u64, raw_patch: bool) -> Option<Arc<Vec<u8>>> {
        let key = (frame_id, raw_patch);
        let payload = self.entries.get(&key)?.clone();
        match payload {
            CachedPayload::Raw(arc) => Some(arc),
            CachedPayload::Compressed {
                compressed,
                uncompressed_len,
            } => {
                let decompressed = lz4_flex::decompress_size_prepended(&compressed).ok()?;
                if decompressed.len() != uncompressed_len {
                    return None;
                }
                let arc = Arc::new(decompressed);
                // Promote back to raw if under limit, otherwise keep compressed.
                if self.raw_bytes_total.saturating_add(arc.len()) <= self.soft_limit_bytes {
                    self.raw_bytes_total += arc.len();
                    self.entries.put(key, CachedPayload::Raw(arc.clone()));
                }
                Some(arc)
            }
        }
    }

    pub fn put(&mut self, frame_id: u64, raw_patch: bool, data: Arc<Vec<u8>>) {
        let key = (frame_id, raw_patch);
        if let Some(old) = self.entries.pop(&key) {
            if let CachedPayload::Raw(old_arc) = old {
                self.raw_bytes_total = self.raw_bytes_total.saturating_sub(old_arc.len());
            }
        }

        // Evict oldest if at capacity before inserting.
        if self.entries.len() == self.entries.cap().get() {
            if let Some((_, popped)) = self.entries.pop_lru() {
                if let CachedPayload::Raw(old_arc) = popped {
                    self.raw_bytes_total = self.raw_bytes_total.saturating_sub(old_arc.len());
                }
            }
        }

        if self.raw_bytes_total.saturating_add(data.len()) > self.soft_limit_bytes {
            self.compress_cold_entries();
        }

        if self.raw_bytes_total.saturating_add(data.len()) <= self.soft_limit_bytes {
            self.raw_bytes_total += data.len();
            self.entries.put(key, CachedPayload::Raw(data));
        } else {
            let compressed = lz4_flex::compress_prepend_size(&data);
            self.entries.put(
                key,
                CachedPayload::Compressed {
                    compressed,
                    uncompressed_len: data.len(),
                },
            );
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.raw_bytes_total = 0;
    }

    pub fn compressed_count(&self) -> usize {
        self.entries
            .iter()
            .filter(|(_, v)| matches!(v, CachedPayload::Compressed { .. }))
            .count()
    }

    fn compress_cold_entries(&mut self) {
        // Compress least-recently-used raw entries until raw_bytes_total <= soft_limit / 2.
        let target = self.soft_limit_bytes / 2;
        let keys_lru_to_mru: Vec<(u64, bool)> =
            self.entries.iter().rev().map(|(k, _)| *k).collect();

        for key in keys_lru_to_mru {
            if self.raw_bytes_total <= target {
                break;
            }
            if let Some(entry) = self.entries.peek_mut(&key) {
                if let CachedPayload::Raw(arc) = entry {
                    let len = arc.len();
                    let compressed = lz4_flex::compress_prepend_size(arc);
                    *entry = CachedPayload::Compressed {
                        compressed,
                        uncompressed_len: len,
                    };
                    self.raw_bytes_total = self.raw_bytes_total.saturating_sub(len);
                }
            }
        }
    }
}

pub fn load_file_bytes(path: &Path) -> Result<Arc<Vec<u8>>, String> {
    let file = std::fs::File::open(path)
        .map_err(|e| format!("Failed to open '{}': {e}", path.display()))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("Failed to stat '{}': {e}", path.display()))?;
    if metadata.len() == 0 {
        return Err("File is empty".to_string());
    }
    // Use memmap2 for fast read without keeping a persistent Windows file lock.
    let mmap = unsafe {
        Mmap::map(&file).map_err(|e| format!("Failed to mmap '{}': {e}", path.display()))?
    };
    Ok(Arc::new(mmap.to_vec()))
}

struct AnimDecoderGuard(*mut WebPAnimDecoder);
impl Drop for AnimDecoderGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { WebPAnimDecoderDelete(self.0) };
        }
    }
}

struct DemuxerGuard(*mut WebPDemuxer);
impl Drop for DemuxerGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { WebPDemuxDelete(self.0) };
        }
    }
}

struct IteratorGuard(WebPIterator);
impl Drop for IteratorGuard {
    fn drop(&mut self) {
        unsafe { WebPDemuxReleaseIterator(&mut self.0) };
    }
}

#[derive(Debug, Clone)]
pub struct DecodedCompositedFrame {
    pub duration_ms: u32,
    pub rgba: Vec<u8>,
}

pub fn decode_composited_frames(
    bytes: &[u8],
    max_frame_index: Option<usize>,
) -> Result<(u32, u32, Vec<DecodedCompositedFrame>), String> {
    if bytes.is_empty() {
        return Err("Empty WebP buffer".to_string());
    }

    let webp_data = WebPData {
        bytes: bytes.as_ptr(),
        size: bytes.len(),
    };

    let mut options: WebPAnimDecoderOptions = unsafe { std::mem::zeroed() };
    if unsafe { WebPAnimDecoderOptionsInit(&mut options) } == 0 {
        return Err("WebPAnimDecoderOptionsInit failed".to_string());
    }
    // Enforce Straight Alpha (non-premultiplied RGBA).
    options.color_mode = MODE_RGBA;
    options.use_threads = 1;

    let dec_ptr = unsafe { WebPAnimDecoderNew(&webp_data, &options) };
    if dec_ptr.is_null() {
        return Err("WebPAnimDecoderNew failed: invalid or unsupported WebP".to_string());
    }
    let _guard = AnimDecoderGuard(dec_ptr);

    let mut info: WebPAnimInfo = unsafe { std::mem::zeroed() };
    if unsafe { WebPAnimDecoderGetInfo(dec_ptr, &mut info) } == 0 {
        return Err("WebPAnimDecoderGetInfo failed".to_string());
    }

    let width = info.canvas_width;
    let height = info.canvas_height;
    let byte_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Canvas dimensions overflow".to_string())?;

    let mut frames = Vec::new();
    let mut prev_timestamp: c_int = 0;

    while unsafe { WebPAnimDecoderHasMoreFrames(dec_ptr) } != 0 {
        let mut buf: *mut u8 = ptr::null_mut();
        let mut timestamp: c_int = 0;
        if unsafe { WebPAnimDecoderGetNext(dec_ptr, &mut buf, &mut timestamp) } == 0 {
            return Err(format!(
                "WebPAnimDecoderGetNext failed at frame {}",
                frames.len()
            ));
        }
        if buf.is_null() {
            return Err("WebPAnimDecoderGetNext returned null buffer".to_string());
        }

        let duration_ms = (timestamp - prev_timestamp).max(0) as u32;
        prev_timestamp = timestamp;

        let rgba = unsafe { slice::from_raw_parts(buf, byte_len) }.to_vec();
        let idx = frames.len();
        frames.push(DecodedCompositedFrame { duration_ms, rgba });

        if let Some(limit) = max_frame_index {
            if idx >= limit {
                break;
            }
        }
    }

    if frames.is_empty() {
        return Err("WebPAnimDecoder produced 0 frames".to_string());
    }

    Ok((width, height, frames))
}

fn wrap_fragment_as_webp(fragment: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    if fragment.len() < 8 {
        return Err("Frame fragment is too short".to_string());
    }
    if &fragment[0..4] == b"RIFF" {
        return Ok(fragment.to_vec());
    }

    let has_alph = &fragment[0..4] == b"ALPH";
    let mut body = Vec::with_capacity(fragment.len() + if has_alph { 22 } else { 4 });
    body.extend_from_slice(b"WEBP");

    if has_alph {
        if width == 0 || height == 0 {
            return Err("Invalid frame dimensions for VP8X wrapper".to_string());
        }
        // Build VP8X chunk (10 bytes payload: flags + 3 reserved + 24-bit w-1 + 24-bit h-1)
        body.extend_from_slice(b"VP8X");
        body.extend_from_slice(&10u32.to_le_bytes());
        let mut vp8x_payload = [0u8; 10];
        vp8x_payload[0] = ALPHA_FLAG as u8;
        let w_m1 = (width - 1).to_le_bytes();
        let h_m1 = (height - 1).to_le_bytes();
        vp8x_payload[4..7].copy_from_slice(&w_m1[0..3]);
        vp8x_payload[7..10].copy_from_slice(&h_m1[0..3]);
        body.extend_from_slice(&vp8x_payload);
    }

    body.extend_from_slice(fragment);
    if body.len() % 2 == 1 {
        body.push(0);
    }

    let riff_size = u32::try_from(body.len()).map_err(|_| "Fragment exceeds RIFF limit")?;
    let mut out = Vec::with_capacity(8 + body.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

pub fn decode_raw_patch(bytes: &[u8], frame_index: usize) -> Result<(u32, u32, Vec<u8>), String> {
    if bytes.is_empty() {
        return Err("Empty WebP buffer".to_string());
    }

    let webp_data = WebPData {
        bytes: bytes.as_ptr(),
        size: bytes.len(),
    };

    let demux_ptr = unsafe { WebPDemux(&webp_data) };
    if demux_ptr.is_null() {
        return Err("WebPDemux failed: invalid WebP bitstream".to_string());
    }
    let _demux_guard = DemuxerGuard(demux_ptr);

    let mut iter: WebPIterator = unsafe { std::mem::zeroed() };
    let frame_num = c_int::try_from(frame_index + 1).map_err(|_| "Frame index overflow")?;
    if unsafe { WebPDemuxGetFrame(demux_ptr, frame_num, &mut iter) } == 0 {
        return Err(format!("WebPDemuxGetFrame failed for frame {frame_index}"));
    }
    let _iter_guard = IteratorGuard(iter);

    if iter.fragment.bytes.is_null() || iter.fragment.size == 0 {
        return Err(format!("Empty fragment for frame {frame_index}"));
    }

    let fragment = unsafe { slice::from_raw_parts(iter.fragment.bytes, iter.fragment.size) };
    let wrapped = wrap_fragment_as_webp(fragment, iter.width as u32, iter.height as u32)?;

    let mut out_w: c_int = 0;
    let mut out_h: c_int = 0;
    let rgba_ptr =
        unsafe { WebPDecodeRGBA(wrapped.as_ptr(), wrapped.len(), &mut out_w, &mut out_h) };
    if rgba_ptr.is_null() {
        return Err(format!("WebPDecodeRGBA failed on patch frame {frame_index}"));
    }

    let w = out_w.max(0) as u32;
    let h = out_h.max(0) as u32;
    let byte_len = (w as usize) * (h as usize) * 4;
    let rgba = unsafe { slice::from_raw_parts(rgba_ptr, byte_len) }.to_vec();
    unsafe { WebPFree(rgba_ptr as *mut c_void) };

    Ok((w, h, rgba))
}

#[cfg(test)]
pub(crate) mod test_helpers {
    use super::*;
    use libwebp_sys::{
        WebPAnimEncoderAdd, WebPAnimEncoderAssemble, WebPAnimEncoderDelete, WebPAnimEncoderNew,
        WebPAnimEncoderOptions, WebPAnimEncoderOptionsInit, WebPConfig, WebPConfigInit,
        WebPDataClear, WebPPicture, WebPPictureFree, WebPPictureImportRGBA, WebPPictureInit,
    };

    pub fn encode_test_animated_webp(
        width: u32,
        height: u32,
        loop_count: i32,
        frames: &[(&[u8], i32)],
    ) -> Vec<u8> {
        unsafe {
            let mut enc_opts: WebPAnimEncoderOptions = std::mem::zeroed();
            assert_ne!(WebPAnimEncoderOptionsInit(&mut enc_opts), 0);
            enc_opts.anim_params.loop_count = loop_count;
            enc_opts.allow_mixed = 0;

            let enc = WebPAnimEncoderNew(width as c_int, height as c_int, &enc_opts);
            assert!(!enc.is_null());

            let mut config: WebPConfig = std::mem::zeroed();
            assert_ne!(WebPConfigInit(&mut config), 0);
            config.lossless = 1;
            config.quality = 100.0;
            config.exact = 1;

            let mut ts = 0i32;
            for (rgba, dur_ms) in frames {
                let mut pic: WebPPicture = std::mem::zeroed();
                assert_ne!(WebPPictureInit(&mut pic), 0);
                pic.use_argb = 1;
                pic.width = width as c_int;
                pic.height = height as c_int;
                assert_ne!(
                    WebPPictureImportRGBA(&mut pic, rgba.as_ptr(), (width * 4) as c_int),
                    0
                );
                assert_ne!(WebPAnimEncoderAdd(enc, &mut pic, ts, &config), 0);
                WebPPictureFree(&mut pic);
                ts += *dur_ms;
            }

            assert_ne!(WebPAnimEncoderAdd(enc, ptr::null_mut(), ts, ptr::null()), 0);

            let mut out_data: WebPData = std::mem::zeroed();
            assert_ne!(WebPAnimEncoderAssemble(enc, &mut out_data), 0);
            let vec = slice::from_raw_parts(out_data.bytes, out_data.size).to_vec();
            WebPDataClear(&mut out_data);
            WebPAnimEncoderDelete(enc);
            vec
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_helpers::encode_test_animated_webp;
    use super::*;
    use crate::webp::riff_parser::parse_riff;

    #[test]
    fn decodes_animated_webp_with_straight_alpha_and_raw_patch() {
        // Frame 0: 4x4 with semi-transparent pixel (200, 100, 50, 128) and zero-alpha pixel (250, 10, 5, 0)
        let mut f0 = vec![0u8; 4 * 4 * 4];
        for px in f0.chunks_exact_mut(4) {
            px.copy_from_slice(&[20, 40, 60, 255]);
        }
        f0[0..4].copy_from_slice(&[200, 100, 50, 128]);
        f0[4..8].copy_from_slice(&[250, 10, 5, 0]);

        // Frame 1: change bottom-right 2x2 pixels
        let mut f1 = f0.clone();
        for y in 2..4 {
            for x in 2..4 {
                let off = (y * 4 + x) * 4;
                f1[off..off + 4].copy_from_slice(&[10, 220, 30, 200]);
            }
        }

        let webp_bytes = encode_test_animated_webp(4, 4, 2, &[(&f0, 100), (&f1, 250)]);
        let riff = parse_riff(&webp_bytes).expect("parse encoded riff");
        assert_eq!(riff.canvas_width, 4);
        assert_eq!(riff.canvas_height, 4);
        assert_eq!(riff.loop_count, 2);
        assert_eq!(riff.anmf_frames.len(), 2);
        assert_eq!(riff.anmf_frames[0].duration_ms, 100);
        assert_eq!(riff.anmf_frames[1].duration_ms, 250);

        let (w, h, decoded) = decode_composited_frames(&webp_bytes, None).expect("decode composited");
        assert_eq!((w, h), (4, 4));
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].rgba.len(), 64);
        assert_eq!(decoded[0].duration_ms, 100);
        assert_eq!(decoded[1].duration_ms, 250);

        // Straight alpha check: NOT premultiplied (would be 100, 50, 25 if premultiplied)
        assert_eq!(&decoded[0].rgba[0..4], &[200, 100, 50, 128]);
        // Exact RGB under alpha = 0 preserved
        assert_eq!(&decoded[0].rgba[4..8], &[250, 10, 5, 0]);

        // Raw patch decode for frame 1 matches ANMF patch dimensions
        let (pw, ph, patch_rgba) = decode_raw_patch(&webp_bytes, 1).expect("decode raw patch");
        assert_eq!(pw, riff.anmf_frames[1].width);
        assert_eq!(ph, riff.anmf_frames[1].height);
        assert_eq!(patch_rgba.len(), (pw * ph * 4) as usize);
    }

    #[test]
    fn frame_cache_compresses_and_decompresses_with_lz4() {
        let mut cache = FrameCache::new(8, 128);
        let f1 = Arc::new(vec![42u8; 100]);
        let f2 = Arc::new(vec![99u8; 100]);
        cache.put(1, false, f1.clone());
        cache.put(2, false, f2.clone());

        assert!(cache.compressed_count() >= 1);
        assert_eq!(cache.get(1, false).unwrap().as_slice(), f1.as_slice());
        assert_eq!(cache.get(2, false).unwrap().as_slice(), f2.as_slice());
    }
}
