use std::path::Path;
use std::time::Instant;

use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::State;

use crate::state::{
    AppState, DocumentMeta, DocumentState, SourceFormat, TimelineAction, TimelineSnapshot,
};
use crate::webp::decoder::load_file_bytes;
use crate::webp::encoder::{encode_animated_webp, EncodeOptions, EncodeProgress, SaveStats};
use crate::webp::image_io::{encode_rgba_to_png, FitMode};

fn open_document_internal(path: String, state: &State<'_, AppState>) -> Result<DocumentMeta, String> {
    let raw_bytes = load_file_bytes(Path::new(&path))?;
    let doc = DocumentState::from_bytes(Some(path), raw_bytes)?;
    let meta = doc.document_meta();

    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    *guard = Some(doc);

    Ok(meta)
}

#[tauri::command]
pub fn open_webp(path: String, state: State<'_, AppState>) -> Result<DocumentMeta, String> {
    open_document_internal(path, &state)
}

#[tauri::command]
pub fn open_image(path: String, state: State<'_, AppState>) -> Result<DocumentMeta, String> {
    open_document_internal(path, &state)
}

#[tauri::command]
pub fn get_frame(
    frame_id: u64,
    raw_patch: bool,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    let bytes = doc.get_frame_bytes(frame_id, raw_patch)?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn get_thumbnail(
    frame_id: u64,
    max_px: u32,
    state: State<'_, AppState>,
) -> Result<Response, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    let png_bytes = doc.get_thumbnail_png(frame_id, max_px)?;
    Ok(Response::new(png_bytes))
}

#[tauri::command]
pub fn export_frame(
    frame_id: u64,
    path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.export_frame(frame_id, Path::new(&path))
}

#[tauri::command]
pub fn replace_frame(
    frame_id: u64,
    img_path: String,
    fit_mode: FitMode,
    state: State<'_, AppState>,
) -> Result<TimelineSnapshot, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.replace_frame(frame_id, Path::new(&img_path), fit_mode)
}

#[tauri::command]
pub fn insert_frames(
    index: usize,
    img_paths: Vec<String>,
    duration_ms: u32,
    fit_mode: FitMode,
    state: State<'_, AppState>,
) -> Result<TimelineSnapshot, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.insert_frames(index, &img_paths, duration_ms, fit_mode)
}

#[tauri::command]
pub fn update_frame_pixels(
    request: Request<'_>,
    state: State<'_, AppState>,
) -> Result<TimelineSnapshot, String> {
    let frame_id_str = request
        .headers()
        .get("x-frame-id")
        .ok_or_else(|| "Missing x-frame-id header".to_string())?
        .to_str()
        .map_err(|_| "Invalid x-frame-id header encoding".to_string())?;
    let frame_id = frame_id_str
        .parse::<u64>()
        .map_err(|_| format!("Invalid x-frame-id value: '{frame_id_str}'"))?;

    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw binary RGBA body".to_string());
    };

    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.update_frame_rgba(frame_id, bytes.clone())
}

#[tauri::command]
pub fn update_timeline(
    action: TimelineAction,
    state: State<'_, AppState>,
) -> Result<TimelineSnapshot, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.update_timeline(action)
}

#[tauri::command]
pub fn undo(state: State<'_, AppState>) -> Result<TimelineSnapshot, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.undo()
}

#[tauri::command]
pub fn redo(state: State<'_, AppState>) -> Result<TimelineSnapshot, String> {
    let mut guard = state
        .document
        .lock()
        .map_err(|_| "Document state lock poisoned".to_string())?;
    let doc = guard
        .as_mut()
        .ok_or_else(|| "No WebP document is currently open".to_string())?;

    doc.redo()
}

#[tauri::command]
pub async fn save_webp(
    path: String,
    options: EncodeOptions,
    on_progress: Channel<EncodeProgress>,
    state: State<'_, AppState>,
) -> Result<SaveStats, String> {
    let (frames, width, height, original_bytes, is_webp_source) = {
        let mut guard = state
            .document
            .lock()
            .map_err(|_| "Document state lock poisoned".to_string())?;
        let doc = guard
            .as_mut()
            .ok_or_else(|| "No document is currently open".to_string())?;
        doc.materialize_if_needed()?;
        if doc.source_format == SourceFormat::WebP {
            doc.loop_count = options.loop_count;
        }
        (
            doc.frames.clone(),
            doc.canvas_width,
            doc.canvas_height,
            Some(doc.riff_metadata.file_size),
            doc.source_format == SourceFormat::WebP,
        )
    };

    let stats = tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let frame_count = frames.len();
        let bytes = encode_animated_webp(&frames, width, height, &options, |progress| {
            let _ = on_progress.send(progress);
        })?;

        let _ = on_progress.send(EncodeProgress {
            current_frame: frame_count,
            total_frames: frame_count,
            phase: "writing".to_string(),
        });

        std::fs::write(&path, &bytes)
            .map_err(|e| format!("Failed to write WebP '{}': {e}", path))?;

        Ok::<SaveStats, String>(SaveStats {
            path,
            output_bytes: bytes.len() as u64,
            original_bytes,
            frame_count,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| format!("Encode task panicked: {e}"))??;

    if is_webp_source {
        if let Ok(mut guard) = state.document.lock() {
            if let Some(doc) = guard.as_mut() {
                doc.file_path = Some(stats.path.clone());
                doc.riff_metadata.file_size = stats.output_bytes;
            }
        }
    }

    Ok(stats)
}

#[tauri::command]
pub async fn save_png(
    path: String,
    state: State<'_, AppState>,
) -> Result<SaveStats, String> {
    let (rgba, width, height, original_bytes, is_png_source) = {
        let mut guard = state
            .document
            .lock()
            .map_err(|_| "Document state lock poisoned".to_string())?;
        let doc = guard
            .as_mut()
            .ok_or_else(|| "No document is currently open".to_string())?;
        let first_id = doc
            .current_frame_metas()
            .first()
            .map(|f| f.id)
            .ok_or_else(|| "Document has no frames".to_string())?;
        let rgba = doc.get_frame_bytes(first_id, false)?;
        (
            rgba,
            doc.canvas_width,
            doc.canvas_height,
            Some(doc.riff_metadata.file_size),
            doc.source_format == SourceFormat::Png,
        )
    };

    let stats = tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let png_bytes = encode_rgba_to_png(&rgba, width, height, false)?;
        std::fs::write(&path, &png_bytes)
            .map_err(|e| format!("Failed to write PNG '{}': {e}", path))?;

        Ok::<SaveStats, String>(SaveStats {
            path,
            output_bytes: png_bytes.len() as u64,
            original_bytes,
            frame_count: 1,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    })
    .await
    .map_err(|e| format!("PNG save task panicked: {e}"))??;

    if is_png_source {
        if let Ok(mut guard) = state.document.lock() {
            if let Some(doc) = guard.as_mut() {
                doc.file_path = Some(stats.path.clone());
                doc.riff_metadata.file_size = stats.output_bytes;
            }
        }
    }

    Ok(stats)
}
