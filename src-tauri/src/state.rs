use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::webp::decoder::{
    decode_composited_frames, decode_raw_patch, FrameCache, DEFAULT_CACHE_CAPACITY,
    DEFAULT_CACHE_SOFT_LIMIT_BYTES,
};
use crate::webp::image_io::{
    export_rgba_to_png_file, generate_thumbnail_png, import_image_to_canvas_rgba, FitMode,
};
use crate::webp::riff_parser::{
    parse_riff, BlendMode, CompressionKind, DisposeMode, RiffMetadata, Vp8xFlags,
};

const MAX_UNDO_HISTORY: usize = 50;
const PNG_SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum SourceFormat {
    #[default]
    WebP,
    Png,
}

#[derive(Clone)]
pub struct FrameData {
    pub id: u64,
    pub rgba: Arc<Vec<u8>>,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrameMeta {
    pub id: u64,
    pub index: usize,
    pub duration_ms: u32,
    pub width: u32,
    pub height: u32,
    pub patch_x: u32,
    pub patch_y: u32,
    pub patch_width: u32,
    pub patch_height: u32,
    pub blend: Option<BlendMode>,
    pub dispose: Option<DisposeMode>,
    pub compression: CompressionKind,
    pub has_alpha_chunk: bool,
    pub payload_bytes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentMeta {
    pub file_path: Option<String>,
    pub file_name: String,
    pub source_format: SourceFormat,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub loop_count: u16,
    pub is_materialized: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub riff_metadata: RiffMetadata,
    pub frames: Vec<FrameMeta>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimelineSnapshot {
    pub frames: Vec<FrameMeta>,
    pub is_materialized: bool,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum TimelineAction {
    Reorder { from_index: usize, to_index: usize },
    Delete { frame_id: u64 },
    SetDuration { frame_id: u64, duration_ms: u32 },
    Duplicate { frame_id: u64 },
}

pub struct DocumentState {
    pub file_path: Option<String>,
    pub source_format: SourceFormat,
    pub raw_bytes: Option<Arc<Vec<u8>>>,
    pub initial_rgba: Option<Arc<Vec<u8>>>,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub loop_count: u16,
    pub riff_metadata: RiffMetadata,
    pub inspect_frames: Vec<FrameMeta>,
    pub frames: Vec<FrameData>,
    pub is_materialized: bool,
    pub next_frame_id: u64,
    pub undo_stack: Vec<Vec<FrameData>>,
    pub redo_stack: Vec<Vec<FrameData>>,
    pub cache: FrameCache,
    pub thumbnail_cache: HashMap<(u64, u32), Arc<Vec<u8>>>,
}

impl DocumentState {
    pub fn from_bytes(file_path: Option<String>, raw_bytes: Arc<Vec<u8>>) -> Result<Self, String> {
        if raw_bytes.starts_with(PNG_SIGNATURE) {
            return Self::from_png_bytes(file_path, raw_bytes);
        }

        let riff_metadata = parse_riff(&raw_bytes)?;
        if riff_metadata.canvas_width == 0 || riff_metadata.canvas_height == 0 {
            return Err("Invalid WebP canvas dimensions (0x0)".to_string());
        }

        let canvas_width = riff_metadata.canvas_width;
        let canvas_height = riff_metadata.canvas_height;
        let loop_count = riff_metadata.loop_count;

        let mut next_frame_id = 1u64;
        let mut inspect_frames = Vec::new();

        if riff_metadata.anmf_frames.is_empty() {
            let has_alph = riff_metadata.chunks.iter().any(|c| c.fourcc == "ALPH");
            let has_vp8l = riff_metadata.chunks.iter().any(|c| c.fourcc == "VP8L");
            let has_vp8 = riff_metadata.chunks.iter().any(|c| c.fourcc == "VP8 ");
            let compression = if has_vp8l {
                CompressionKind::Lossless
            } else if has_vp8 && has_alph {
                CompressionKind::LossyWithAlpha
            } else if has_vp8 {
                CompressionKind::Lossy
            } else {
                CompressionKind::Unknown
            };
            let payload_bytes = riff_metadata
                .chunks
                .iter()
                .filter(|c| matches!(c.fourcc.as_str(), "VP8 " | "VP8L" | "ALPH"))
                .map(|c| c.size)
                .sum();

            let id = next_frame_id;
            next_frame_id += 1;
            inspect_frames.push(FrameMeta {
                id,
                index: 0,
                duration_ms: 100,
                width: canvas_width,
                height: canvas_height,
                patch_x: 0,
                patch_y: 0,
                patch_width: canvas_width,
                patch_height: canvas_height,
                blend: None,
                dispose: None,
                compression,
                has_alpha_chunk: has_alph,
                payload_bytes,
            });
        } else {
            for anmf in &riff_metadata.anmf_frames {
                let id = next_frame_id;
                next_frame_id += 1;
                inspect_frames.push(FrameMeta {
                    id,
                    index: anmf.index,
                    duration_ms: anmf.duration_ms,
                    width: canvas_width,
                    height: canvas_height,
                    patch_x: anmf.x,
                    patch_y: anmf.y,
                    patch_width: anmf.width,
                    patch_height: anmf.height,
                    blend: Some(anmf.blend),
                    dispose: Some(anmf.dispose),
                    compression: anmf.compression,
                    has_alpha_chunk: anmf.has_alpha_chunk,
                    payload_bytes: anmf.payload_bytes,
                });
            }
        }

        Ok(Self {
            file_path,
            source_format: SourceFormat::WebP,
            raw_bytes: Some(raw_bytes),
            initial_rgba: None,
            canvas_width,
            canvas_height,
            loop_count,
            riff_metadata,
            inspect_frames,
            frames: Vec::new(),
            is_materialized: false,
            next_frame_id,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: FrameCache::new(DEFAULT_CACHE_CAPACITY, DEFAULT_CACHE_SOFT_LIMIT_BYTES),
            thumbnail_cache: HashMap::new(),
        })
    }

    fn from_png_bytes(file_path: Option<String>, raw_bytes: Arc<Vec<u8>>) -> Result<Self, String> {
        let dyn_img = image::load_from_memory_with_format(&raw_bytes, image::ImageFormat::Png)
            .map_err(|e| format!("Failed to decode PNG: {e}"))?;
        let color_has_alpha = dyn_img.color().has_alpha();
        let rgba_img = dyn_img.to_rgba8();
        let (canvas_width, canvas_height) = rgba_img.dimensions();
        if canvas_width == 0 || canvas_height == 0 {
            return Err("Invalid PNG dimensions (0x0)".to_string());
        }
        let rgba_vec = rgba_img.into_raw();
        let has_alpha = color_has_alpha || rgba_vec.chunks_exact(4).any(|px| px[3] < 255);
        let rgba_arc = Arc::new(rgba_vec);

        let riff_metadata = RiffMetadata {
            file_size: raw_bytes.len() as u64,
            riff_size: 0,
            canvas_width,
            canvas_height,
            is_animated: false,
            has_vp8x: false,
            vp8x_flags: Vp8xFlags {
                alpha: has_alpha,
                ..Default::default()
            },
            bg_color: None,
            loop_count: 0,
            has_iccp: false,
            has_exif: false,
            has_xmp: false,
            chunks: Vec::new(),
            anmf_frames: Vec::new(),
        };

        let inspect_frames = vec![FrameMeta {
            id: 1,
            index: 0,
            duration_ms: 0,
            width: canvas_width,
            height: canvas_height,
            patch_x: 0,
            patch_y: 0,
            patch_width: canvas_width,
            patch_height: canvas_height,
            blend: None,
            dispose: None,
            compression: CompressionKind::Lossless,
            has_alpha_chunk: false,
            payload_bytes: raw_bytes.len() as u32,
        }];

        Ok(Self {
            file_path,
            source_format: SourceFormat::Png,
            raw_bytes: Some(raw_bytes),
            initial_rgba: Some(rgba_arc),
            canvas_width,
            canvas_height,
            loop_count: 0,
            riff_metadata,
            inspect_frames,
            frames: Vec::new(),
            is_materialized: false,
            next_frame_id: 2,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            cache: FrameCache::new(DEFAULT_CACHE_CAPACITY, DEFAULT_CACHE_SOFT_LIMIT_BYTES),
            thumbnail_cache: HashMap::new(),
        })
    }

    pub fn document_meta(&self) -> DocumentMeta {
        let default_name = match self.source_format {
            SourceFormat::WebP => "Untitled.webp",
            SourceFormat::Png => "Untitled.png",
        };
        let file_name = self
            .file_path
            .as_deref()
            .and_then(|p| Path::new(p).file_name())
            .and_then(|n| n.to_str())
            .unwrap_or(default_name)
            .to_string();

        DocumentMeta {
            file_path: self.file_path.clone(),
            file_name,
            source_format: self.source_format,
            canvas_width: self.canvas_width,
            canvas_height: self.canvas_height,
            loop_count: self.loop_count,
            is_materialized: self.is_materialized,
            can_undo: !self.undo_stack.is_empty(),
            can_redo: !self.redo_stack.is_empty(),
            riff_metadata: self.riff_metadata.clone(),
            frames: self.current_frame_metas(),
        }
    }

    pub fn timeline_snapshot(&self) -> TimelineSnapshot {
        TimelineSnapshot {
            frames: self.current_frame_metas(),
            is_materialized: self.is_materialized,
            can_undo: !self.undo_stack.is_empty(),
            can_redo: !self.redo_stack.is_empty(),
        }
    }

    pub fn current_frame_metas(&self) -> Vec<FrameMeta> {
        if !self.is_materialized {
            return self.inspect_frames.clone();
        }
        self.frames
            .iter()
            .enumerate()
            .map(|(index, frame)| FrameMeta {
                id: frame.id,
                index,
                duration_ms: frame.duration_ms,
                width: self.canvas_width,
                height: self.canvas_height,
                patch_x: 0,
                patch_y: 0,
                patch_width: self.canvas_width,
                patch_height: self.canvas_height,
                blend: None,
                dispose: None,
                compression: CompressionKind::Unknown,
                has_alpha_chunk: false,
                payload_bytes: frame.rgba.len() as u32,
            })
            .collect()
    }

    pub fn get_frame_bytes(&mut self, frame_id: u64, raw_patch: bool) -> Result<Vec<u8>, String> {
        if self.is_materialized {
            let frame = self
                .frames
                .iter()
                .find(|f| f.id == frame_id)
                .ok_or_else(|| format!("Frame id {frame_id} not found"))?;
            return Ok((*frame.rgba).clone());
        }

        if self.source_format == SourceFormat::Png {
            let matches = self.inspect_frames.iter().any(|f| f.id == frame_id);
            if !matches {
                return Err(format!("Frame id {frame_id} not found"));
            }
            let rgba = self
                .initial_rgba
                .as_ref()
                .ok_or_else(|| "PNG RGBA buffer is unavailable".to_string())?;
            return Ok((**rgba).clone());
        }

        if let Some(cached) = self.cache.get(frame_id, raw_patch) {
            return Ok((*cached).clone());
        }

        let target_index = self
            .inspect_frames
            .iter()
            .position(|f| f.id == frame_id)
            .ok_or_else(|| format!("Frame id {frame_id} not found"))?;

        let raw_bytes = self
            .raw_bytes
            .as_ref()
            .ok_or_else(|| "Original WebP bytes are unavailable".to_string())?
            .clone();

        if raw_patch {
            let (_, _, rgba) = decode_raw_patch(&raw_bytes, target_index)?;
            let arc = Arc::new(rgba);
            self.cache.put(frame_id, true, arc.clone());
            return Ok((*arc).clone());
        }

        let (_, _, decoded) = decode_composited_frames(&raw_bytes, Some(target_index))?;
        let mut target_rgba: Option<Arc<Vec<u8>>> = None;

        for (idx, frame) in decoded.into_iter().enumerate() {
            if let Some(meta) = self.inspect_frames.get(idx) {
                let arc = Arc::new(frame.rgba);
                self.cache.put(meta.id, false, arc.clone());
                if idx == target_index {
                    target_rgba = Some(arc);
                }
            }
        }

        target_rgba
            .map(|arc| (*arc).clone())
            .ok_or_else(|| format!("Failed to decode frame index {target_index}"))
    }

    pub fn get_thumbnail_png(&mut self, frame_id: u64, max_px: u32) -> Result<Vec<u8>, String> {
        let clamped_px = max_px.clamp(16, 512);
        if let Some(cached) = self.thumbnail_cache.get(&(frame_id, clamped_px)) {
            return Ok((**cached).clone());
        }

        let rgba = self.get_frame_bytes(frame_id, false)?;
        let png = generate_thumbnail_png(&rgba, self.canvas_width, self.canvas_height, clamped_px)?;
        let arc = Arc::new(png.clone());
        self.thumbnail_cache.insert((frame_id, clamped_px), arc);
        Ok(png)
    }

    pub fn materialize_if_needed(&mut self) -> Result<(), String> {
        if self.is_materialized {
            return Ok(());
        }
        if self.source_format == SourceFormat::Png {
            let rgba = self
                .initial_rgba
                .clone()
                .ok_or_else(|| "PNG RGBA buffer is unavailable for materialization".to_string())?;
            let meta = self
                .inspect_frames
                .first()
                .ok_or_else(|| "PNG frame metadata missing".to_string())?;
            self.frames = vec![FrameData {
                id: meta.id,
                rgba,
                duration_ms: meta.duration_ms,
            }];
            self.is_materialized = true;
            self.cache.clear();
            return Ok(());
        }
        let raw_bytes = self
            .raw_bytes
            .as_ref()
            .ok_or_else(|| "Original WebP bytes are unavailable for materialization".to_string())?
            .clone();

        let (_, _, decoded) = decode_composited_frames(&raw_bytes, None)?;
        let mut materialized = Vec::with_capacity(decoded.len());

        for (idx, frame) in decoded.into_iter().enumerate() {
            let (id, duration_ms) = if let Some(meta) = self.inspect_frames.get(idx) {
                (meta.id, meta.duration_ms)
            } else {
                let id = self.next_frame_id;
                self.next_frame_id += 1;
                (id, frame.duration_ms)
            };
            materialized.push(FrameData {
                id,
                rgba: Arc::new(frame.rgba),
                duration_ms,
            });
        }

        self.frames = materialized;
        self.is_materialized = true;
        self.cache.clear();
        Ok(())
    }

    fn push_undo_snapshot(&mut self) {
        self.undo_stack.push(self.frames.clone());
        if self.undo_stack.len() > MAX_UNDO_HISTORY {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
    }

    fn invalidate_thumbnails_for(&mut self, frame_id: u64) {
        self.thumbnail_cache.retain(|(fid, _), _| *fid != frame_id);
    }

    pub fn export_frame(&mut self, frame_id: u64, path: &Path) -> Result<(), String> {
        let rgba = self.get_frame_bytes(frame_id, false)?;
        export_rgba_to_png_file(&rgba, self.canvas_width, self.canvas_height, path)
    }

    pub fn replace_frame(
        &mut self,
        frame_id: u64,
        img_path: &Path,
        fit_mode: FitMode,
    ) -> Result<TimelineSnapshot, String> {
        self.materialize_if_needed()?;
        let new_rgba = import_image_to_canvas_rgba(
            img_path,
            self.canvas_width,
            self.canvas_height,
            fit_mode,
        )?;
        let pos = self
            .frames
            .iter()
            .position(|f| f.id == frame_id)
            .ok_or_else(|| format!("Frame id {frame_id} not found"))?;

        self.push_undo_snapshot();
        self.frames[pos].rgba = Arc::new(new_rgba);
        self.invalidate_thumbnails_for(frame_id);
        Ok(self.timeline_snapshot())
    }

    pub fn update_frame_rgba(
        &mut self,
        frame_id: u64,
        rgba: Vec<u8>,
    ) -> Result<TimelineSnapshot, String> {
        self.materialize_if_needed()?;
        let expected_len = (self.canvas_width as usize)
            .checked_mul(self.canvas_height as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| "Canvas dimensions overflow".to_string())?;
        if rgba.len() != expected_len {
            return Err(format!(
                "Frame pixel buffer length mismatch: expected {}, got {}",
                expected_len,
                rgba.len()
            ));
        }

        let pos = self
            .frames
            .iter()
            .position(|f| f.id == frame_id)
            .ok_or_else(|| format!("Frame id {frame_id} not found"))?;

        self.push_undo_snapshot();
        self.frames[pos].rgba = Arc::new(rgba);
        self.invalidate_thumbnails_for(frame_id);
        Ok(self.timeline_snapshot())
    }

    pub fn insert_frames(
        &mut self,
        index: usize,
        img_paths: &[String],
        duration_ms: u32,
        fit_mode: FitMode,
    ) -> Result<TimelineSnapshot, String> {
        if self.source_format == SourceFormat::Png {
            return Err("Cannot insert multiple frames into a PNG image".to_string());
        }
        if img_paths.is_empty() {
            return Ok(self.timeline_snapshot());
        }
        self.materialize_if_needed()?;

        let mut loaded = Vec::with_capacity(img_paths.len());
        for p in img_paths {
            let rgba = import_image_to_canvas_rgba(
                Path::new(p),
                self.canvas_width,
                self.canvas_height,
                fit_mode,
            )?;
            loaded.push(rgba);
        }

        self.push_undo_snapshot();
        let insert_at = index.min(self.frames.len());
        for (offset, rgba) in loaded.into_iter().enumerate() {
            let id = self.next_frame_id;
            self.next_frame_id += 1;
            self.frames.insert(
                insert_at + offset,
                FrameData {
                    id,
                    rgba: Arc::new(rgba),
                    duration_ms,
                },
            );
        }

        Ok(self.timeline_snapshot())
    }

    pub fn update_timeline(&mut self, action: TimelineAction) -> Result<TimelineSnapshot, String> {
        if self.source_format == SourceFormat::Png {
            return Err("Timeline animation edits are not supported for PNG images".to_string());
        }
        self.materialize_if_needed()?;

        match action {
            TimelineAction::Reorder {
                from_index,
                to_index,
            } => {
                if from_index >= self.frames.len() || to_index >= self.frames.len() {
                    return Err("Reorder index out of bounds".to_string());
                }
                if from_index != to_index {
                    self.push_undo_snapshot();
                    let frame = self.frames.remove(from_index);
                    self.frames.insert(to_index, frame);
                }
            }
            TimelineAction::Delete { frame_id } => {
                if self.frames.len() <= 1 {
                    return Err("Cannot delete the last remaining frame".to_string());
                }
                let pos = self
                    .frames
                    .iter()
                    .position(|f| f.id == frame_id)
                    .ok_or_else(|| format!("Frame id {frame_id} not found"))?;
                self.push_undo_snapshot();
                self.frames.remove(pos);
                self.invalidate_thumbnails_for(frame_id);
            }
            TimelineAction::SetDuration {
                frame_id,
                duration_ms,
            } => {
                let pos = self
                    .frames
                    .iter()
                    .position(|f| f.id == frame_id)
                    .ok_or_else(|| format!("Frame id {frame_id} not found"))?;
                if self.frames[pos].duration_ms != duration_ms {
                    self.push_undo_snapshot();
                    self.frames[pos].duration_ms = duration_ms;
                }
            }
            TimelineAction::Duplicate { frame_id } => {
                let pos = self
                    .frames
                    .iter()
                    .position(|f| f.id == frame_id)
                    .ok_or_else(|| format!("Frame id {frame_id} not found"))?;
                self.push_undo_snapshot();
                let source = &self.frames[pos];
                let new_id = self.next_frame_id;
                self.next_frame_id += 1;
                let copy = FrameData {
                    id: new_id,
                    rgba: source.rgba.clone(),
                    duration_ms: source.duration_ms,
                };
                self.frames.insert(pos + 1, copy);
            }
        }

        Ok(self.timeline_snapshot())
    }

    pub fn undo(&mut self) -> Result<TimelineSnapshot, String> {
        let prev = self
            .undo_stack
            .pop()
            .ok_or_else(|| "Nothing to undo".to_string())?;
        self.redo_stack.push(self.frames.clone());
        self.frames = prev;
        self.thumbnail_cache.clear();
        Ok(self.timeline_snapshot())
    }

    pub fn redo(&mut self) -> Result<TimelineSnapshot, String> {
        let next = self
            .redo_stack
            .pop()
            .ok_or_else(|| "Nothing to redo".to_string())?;
        self.undo_stack.push(self.frames.clone());
        self.frames = next;
        self.thumbnail_cache.clear();
        Ok(self.timeline_snapshot())
    }
}

#[derive(Default)]
pub struct AppState {
    pub document: Mutex<Option<DocumentState>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::webp::decoder::test_helpers::encode_test_animated_webp;

    #[test]
    fn document_state_inspect_and_get_frame_bytes() {
        let f0 = vec![120u8; 4 * 4 * 4];
        let mut f1 = vec![120u8; 4 * 4 * 4];
        f1[0..4].copy_from_slice(&[10, 20, 30, 180]);

        let bytes = Arc::new(encode_test_animated_webp(
            4,
            4,
            0,
            &[(&f0, 80), (&f1, 160)],
        ));
        let mut doc = DocumentState::from_bytes(Some("test_anim.webp".into()), bytes)
            .expect("create DocumentState");

        let meta = doc.document_meta();
        assert_eq!(meta.file_name, "test_anim.webp");
        assert_eq!(meta.canvas_width, 4);
        assert_eq!(meta.canvas_height, 4);
        assert_eq!(meta.frames.len(), 2);
        assert!(!meta.is_materialized);

        let f1_id = meta.frames[1].id;
        let composited = doc.get_frame_bytes(f1_id, false).expect("composited frame 1");
        assert_eq!(composited.len(), 4 * 4 * 4);
        assert_eq!(&composited[0..4], &[10, 20, 30, 180]);

        let patch = doc.get_frame_bytes(f1_id, true).expect("raw patch frame 1");
        assert_eq!(
            patch.len(),
            (meta.frames[1].patch_width * meta.frames[1].patch_height * 4) as usize
        );

        let thumb1 = doc.get_thumbnail_png(f1_id, 96).expect("thumbnail png");
        assert_eq!(&thumb1[0..8], b"\x89PNG\r\n\x1a\n");
        let thumb2 = doc
            .get_thumbnail_png(f1_id, 96)
            .expect("cached thumbnail png");
        assert_eq!(thumb1, thumb2);
    }

    #[test]
    fn document_state_handles_static_webp() {
        let rgba = vec![255u8; 2 * 2 * 4];
        let mut out_ptr: *mut u8 = std::ptr::null_mut();
        let size = unsafe {
            libwebp_sys::WebPEncodeLosslessRGBA(rgba.as_ptr(), 2, 2, 8, &mut out_ptr)
        };
        assert!(size > 0 && !out_ptr.is_null());
        let bytes = unsafe { std::slice::from_raw_parts(out_ptr, size) }.to_vec();
        unsafe { libwebp_sys::WebPFree(out_ptr as *mut std::os::raw::c_void) };

        let mut doc = DocumentState::from_bytes(Some("static.webp".into()), Arc::new(bytes))
            .expect("static webp");
        let meta = doc.document_meta();
        assert!(!meta.riff_metadata.is_animated);
        assert_eq!(meta.frames.len(), 1);
        let px = doc
            .get_frame_bytes(meta.frames[0].id, false)
            .expect("static pixels");
        assert_eq!(px.len(), 2 * 2 * 4);
    }

    #[test]
    fn materializes_and_supports_editing_and_undo_redo() {
        let f0 = vec![10u8; 4 * 4 * 4];
        let f1 = vec![200u8; 4 * 4 * 4];
        let bytes = Arc::new(encode_test_animated_webp(
            4,
            4,
            0,
            &[(&f0, 80), (&f1, 160)],
        ));
        let mut doc = DocumentState::from_bytes(Some("edit.webp".into()), bytes).unwrap();
        let id0 = doc.inspect_frames[0].id;
        let id1 = doc.inspect_frames[1].id;

        // Reorder frames 0 -> 1
        let snap1 = doc
            .update_timeline(TimelineAction::Reorder {
                from_index: 0,
                to_index: 1,
            })
            .unwrap();
        assert!(snap1.is_materialized);
        assert!(snap1.can_undo);
        assert!(!snap1.can_redo);
        assert_eq!(snap1.frames.iter().map(|f| f.id).collect::<Vec<_>>(), vec![id1, id0]);

        // Duplicate frame
        let snap2 = doc
            .update_timeline(TimelineAction::Duplicate { frame_id: id1 })
            .unwrap();
        assert_eq!(snap2.frames.len(), 3);
        let dup_id = snap2.frames[1].id;

        // Set duration
        let snap3 = doc
            .update_timeline(TimelineAction::SetDuration {
                frame_id: dup_id,
                duration_ms: 333,
            })
            .unwrap();
        assert_eq!(snap3.frames[1].duration_ms, 333);

        // Delete duplicated frame
        let snap4 = doc
            .update_timeline(TimelineAction::Delete { frame_id: dup_id })
            .unwrap();
        assert_eq!(snap4.frames.len(), 2);

        // Undo delete -> restores 3 frames with 333ms
        let u1 = doc.undo().unwrap();
        assert_eq!(u1.frames.len(), 3);
        assert_eq!(u1.frames[1].duration_ms, 333);
        assert!(u1.can_redo);

        // Redo delete -> back to 2 frames
        let r1 = doc.redo().unwrap();
        assert_eq!(r1.frames.len(), 2);
    }

    #[test]
    fn export_and_replace_and_insert_frames() {
        let f0 = vec![15u8; 4 * 4 * 4];
        let mut f1 = vec![0u8; 4 * 4 * 4];
        f1[0..4].copy_from_slice(&[210, 90, 45, 128]);
        let bytes = Arc::new(encode_test_animated_webp(
            4,
            4,
            0,
            &[(&f0, 100), (&f1, 100)],
        ));
        let mut doc = DocumentState::from_bytes(Some("io.webp".into()), bytes).unwrap();
        let id0 = doc.inspect_frames[0].id;
        let id1 = doc.inspect_frames[1].id;

        let mut png_path = std::env::temp_dir();
        png_path.push(format!("webp_step5_io_{}.png", std::process::id()));

        doc.export_frame(id1, &png_path).expect("export png");
        let replaced = doc
            .replace_frame(id0, &png_path, FitMode::PadCenter)
            .expect("replace frame 0");
        assert!(replaced.is_materialized);
        assert_eq!(replaced.frames[0].duration_ms, 100);
        let replaced_px = doc.get_frame_bytes(id0, false).unwrap();
        assert_eq!(&replaced_px[0..4], &[210, 90, 45, 128]);

        let inserted = doc
            .insert_frames(1, &[png_path.to_string_lossy().to_string()], 222, FitMode::Stretch)
            .expect("insert frame");
        let _ = std::fs::remove_file(&png_path);
        assert_eq!(inserted.frames.len(), 3);
        assert_eq!(inserted.frames[1].duration_ms, 222);
    }

    #[test]
    fn update_frame_rgba_validates_and_supports_undo_redo() {
        let f0 = vec![255u8; 4 * 4 * 4];
        let bytes = Arc::new(encode_test_animated_webp(4, 4, 0, &[(&f0, 100)]));
        let mut doc = DocumentState::from_bytes(Some("erase.webp".into()), bytes).unwrap();
        let id0 = doc.inspect_frames[0].id;

        // Prime thumbnail cache before editing
        let thumb_before = doc.get_thumbnail_png(id0, 64).expect("thumb before");

        // Reject invalid length
        let err = doc
            .update_frame_rgba(id0, vec![0u8; 12])
            .expect_err("should reject wrong buffer length");
        assert!(err.contains("length mismatch"));

        // Erase top-left 2 pixels to transparent
        let mut edited = doc.get_frame_bytes(id0, false).unwrap();
        edited[0..8].fill(0);
        let snap = doc.update_frame_rgba(id0, edited).expect("update rgba");
        assert!(snap.is_materialized);
        assert!(snap.can_undo);
        assert!(!snap.can_redo);

        let updated_px = doc.get_frame_bytes(id0, false).unwrap();
        assert_eq!(&updated_px[0..8], &[0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&updated_px[8..12], &[255, 255, 255, 255]);

        // Thumbnail cache was invalidated and reflects updated frame
        let thumb_after = doc.get_thumbnail_png(id0, 64).expect("thumb after");
        assert_ne!(thumb_before, thumb_after);

        // Undo restores original pixels
        let undo_snap = doc.undo().expect("undo rgba edit");
        assert!(!undo_snap.can_undo);
        assert!(undo_snap.can_redo);
        let restored = doc.get_frame_bytes(id0, false).unwrap();
        assert_eq!(&restored[0..4], &[255, 255, 255, 255]);

        // Redo reapplies erased pixels
        let redo_snap = doc.redo().expect("redo rgba edit");
        assert!(redo_snap.can_undo);
        let re_erased = doc.get_frame_bytes(id0, false).unwrap();
        assert_eq!(&re_erased[0..8], &[0, 0, 0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn document_state_handles_png_erase_undo_and_blocks_animation_edits() {
        use crate::webp::image_io::encode_rgba_to_png;

        let mut rgba = vec![240u8; 4 * 4 * 4];
        rgba[0..4].copy_from_slice(&[200, 100, 50, 128]);
        let png_bytes = encode_rgba_to_png(&rgba, 4, 4, false).expect("encode png fixture");

        let mut doc =
            DocumentState::from_bytes(Some("sample.png".into()), Arc::new(png_bytes))
                .expect("open png");
        let meta = doc.document_meta();
        assert_eq!(meta.source_format, SourceFormat::Png);
        assert_eq!(meta.file_name, "sample.png");
        assert_eq!(meta.canvas_width, 4);
        assert_eq!(meta.canvas_height, 4);
        assert!(!meta.is_materialized);
        assert!(meta.riff_metadata.vp8x_flags.alpha);
        assert_eq!(meta.frames.len(), 1);

        let id0 = meta.frames[0].id;
        let decoded = doc.get_frame_bytes(id0, false).expect("read png pixels");
        assert_eq!(&decoded[0..4], &[200, 100, 50, 128]);

        // Animation edits should be rejected for PNG
        assert!(doc
            .update_timeline(TimelineAction::Duplicate { frame_id: id0 })
            .is_err());
        assert!(doc
            .insert_frames(0, &["extra.png".to_string()], 100, FitMode::PadCenter)
            .is_err());

        // Erase pixel & verify undo/redo
        let mut edited = decoded;
        edited[0..4].fill(0);
        let snap = doc.update_frame_rgba(id0, edited).expect("erase png pixel");
        assert!(snap.is_materialized);
        assert!(snap.can_undo);
        assert_eq!(&doc.get_frame_bytes(id0, false).unwrap()[0..4], &[0, 0, 0, 0]);

        doc.undo().expect("undo png erase");
        assert_eq!(
            &doc.get_frame_bytes(id0, false).unwrap()[0..4],
            &[200, 100, 50, 128]
        );
    }
}
