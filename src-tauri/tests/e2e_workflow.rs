use std::path::PathBuf;
use std::sync::Arc;

use webp_inspector_lib::state::{DocumentState, FrameData, SourceFormat, TimelineAction};
use webp_inspector_lib::webp::decoder::load_file_bytes;
use webp_inspector_lib::webp::encoder::{encode_animated_webp, EncodeOptions};
use webp_inspector_lib::webp::image_io::{
    encode_rgba_to_png, export_rgba_to_png_file, FitMode,
};
use webp_inspector_lib::webp::riff_parser::CompressionKind;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let mut dir = std::env::temp_dir();
        let unique = format!(
            "{}_{}_{}",
            prefix,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        dir.push(unique);
        std::fs::create_dir_all(&dir).expect("create temp e2e dir");
        Self(dir)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn solid_rgba(width: u32, height: u32, rgba: [u8; 4]) -> Vec<u8> {
    let mut buf = vec![0u8; (width * height * 4) as usize];
    for px in buf.chunks_exact_mut(4) {
        px.copy_from_slice(&rgba);
    }
    buf
}

#[test]
fn e2e_full_six_step_animated_webp_lifecycle() {
    let tmp = TempDirGuard::new("webp_checker_e2e");

    // --- Setup: create a real 3-frame 16x16 animated WebP on disk ---
    let width = 16u32;
    let height = 16u32;

    let mut f0 = solid_rgba(width, height, [20, 40, 60, 255]);
    // Semi-transparent Straight Alpha pixel + transparent pixel with preserved RGB
    f0[0..4].copy_from_slice(&[200, 100, 50, 128]);
    f0[4..8].copy_from_slice(&[240, 20, 10, 0]);

    let mut f1 = f0.clone();
    // Modify an 8x8 quadrant so libwebp generates a sub-canvas ANMF patch
    for y in 8..16 {
        for x in 8..16 {
            let off = (y * width as usize + x) * 4;
            f1[off..off + 4].copy_from_slice(&[10, 210, 90, 200]);
        }
    }

    let mut f2 = solid_rgba(width, height, [80, 30, 190, 255]);
    f2[0..4].copy_from_slice(&[180, 90, 45, 160]);

    let initial_frames = vec![
        FrameData {
            id: 1,
            rgba: Arc::new(f0.clone()),
            duration_ms: 80,
        },
        FrameData {
            id: 2,
            rgba: Arc::new(f1.clone()),
            duration_ms: 140,
        },
        FrameData {
            id: 3,
            rgba: Arc::new(f2.clone()),
            duration_ms: 200,
        },
    ];

    let initial_opts = EncodeOptions {
        lossless: true,
        quality: 90.0,
        method: 4,
        allow_mixed: false,
        loop_count: 2,
        exact: true,
    };

    let input_webp_path = tmp.path("input_anim.webp");
    let input_webp_bytes =
        encode_animated_webp(&initial_frames, width, height, &initial_opts, |_| {})
            .expect("encode fixture animated webp");
    std::fs::write(&input_webp_path, &input_webp_bytes).expect("write fixture webp");

    // --- Step 1 & 2: Open WebP via memmap2, parse RIFF, decode composited & raw_patch ---
    let loaded_bytes = load_file_bytes(&input_webp_path).expect("mmap load input webp");
    let mut doc = DocumentState::from_bytes(
        Some(input_webp_path.to_string_lossy().into_owned()),
        loaded_bytes,
    )
    .expect("open DocumentState");

    let meta = doc.document_meta();
    assert_eq!(meta.file_name, "input_anim.webp");
    assert_eq!(meta.canvas_width, width);
    assert_eq!(meta.canvas_height, height);
    assert_eq!(meta.loop_count, 2);
    assert!(!meta.is_materialized);
    assert!(meta.riff_metadata.is_animated);
    assert!(meta.riff_metadata.vp8x_flags.animation);
    assert!(meta.riff_metadata.vp8x_flags.alpha);
    assert_eq!(meta.frames.len(), 3);
    assert_eq!(meta.frames[0].duration_ms, 80);
    assert_eq!(meta.frames[1].duration_ms, 140);
    assert_eq!(meta.frames[2].duration_ms, 200);
    assert_eq!(meta.frames[0].compression, CompressionKind::Lossless);

    let id0 = meta.frames[0].id;
    let id1 = meta.frames[1].id;
    let id2 = meta.frames[2].id;

    // --- Step 3: Verify Straight Alpha RGBA pixel inspection & raw patch ---
    let frame0_rgba = doc.get_frame_bytes(id0, false).expect("decode composited f0");
    assert_eq!(frame0_rgba.len(), (width * height * 4) as usize);
    assert_eq!(&frame0_rgba[0..4], &[200, 100, 50, 128]);
    assert_eq!(&frame0_rgba[4..8], &[240, 20, 10, 0]);

    let frame1_patch = doc.get_frame_bytes(id1, true).expect("decode raw patch f1");
    assert_eq!(
        frame1_patch.len(),
        (meta.frames[1].patch_width * meta.frames[1].patch_height * 4) as usize
    );

    // --- Step 4: Thumbnail generation & caching ---
    let thumb_png = doc.get_thumbnail_png(id1, 96).expect("thumbnail png");
    assert_eq!(&thumb_png[0..8], b"\x89PNG\r\n\x1a\n");

    // --- Step 5: Export PNG, external image import/replace, insert, reorder, duplicate, delete, undo/redo ---
    let exported_png = tmp.path("exported_f0.png");
    doc.export_frame(id0, &exported_png).expect("export f0 png");
    assert!(exported_png.exists());

    // Create a mismatched 8x4 RGBA PNG to test FitMode::PadCenter replacement
    let patch_png = tmp.path("external_8x4.png");
    let ext_rgba = solid_rgba(8, 4, [255, 64, 32, 192]);
    export_rgba_to_png_file(&ext_rgba, 8, 4, &patch_png).expect("write external png");

    // Replace frame 1 with 8x4 image padded/centered onto 16x16 canvas
    let snap_replace = doc
        .replace_frame(id1, &patch_png, FitMode::PadCenter)
        .expect("replace frame 1");
    assert!(snap_replace.is_materialized);
    assert!(snap_replace.can_undo);
    let replaced_f1_rgba = doc.get_frame_bytes(id1, false).expect("read replaced f1");
    // Top-left (0,0) is transparent padding; center pixel (4, 6) is our external color
    assert_eq!(&replaced_f1_rgba[0..4], &[0, 0, 0, 0]);
    let center_off = (6 * width as usize + 4) * 4;
    assert_eq!(&replaced_f1_rgba[center_off..center_off + 4], &[255, 64, 32, 192]);

    // Insert an externally edited PNG at index 3 with duration 310ms
    let edited_insert_png = tmp.path("edited_insert.png");
    let mut edited_insert_rgba = f0.clone();
    edited_insert_rgba[8..12].copy_from_slice(&[50, 150, 250, 220]);
    export_rgba_to_png_file(&edited_insert_rgba, width, height, &edited_insert_png)
        .expect("write edited insert png");

    let snap_insert = doc
        .insert_frames(
            3,
            &[edited_insert_png.to_string_lossy().into_owned()],
            310,
            FitMode::Stretch,
        )
        .expect("insert frame");
    assert_eq!(snap_insert.frames.len(), 4);
    let inserted_id = snap_insert.frames[3].id;
    assert_eq!(snap_insert.frames[3].duration_ms, 310);

    // Reorder: move frame 0 to index 2 => [id1, id2, id0, inserted_id]
    let snap_reorder = doc
        .update_timeline(TimelineAction::Reorder {
            from_index: 0,
            to_index: 2,
        })
        .expect("reorder");
    assert_eq!(
        snap_reorder
            .frames
            .iter()
            .map(|f| f.id)
            .collect::<Vec<_>>(),
        vec![id1, id2, id0, inserted_id]
    );

    // Duplicate id2 (currently at index 1) => [id1, id2, dup_id, id0, inserted_id]
    let snap_dup = doc
        .update_timeline(TimelineAction::Duplicate { frame_id: id2 })
        .expect("duplicate");
    assert_eq!(snap_dup.frames.len(), 5);
    let dup_id = snap_dup.frames[2].id;

    // Set duration of duplicated frame to 275ms
    let snap_dur = doc
        .update_timeline(TimelineAction::SetDuration {
            frame_id: dup_id,
            duration_ms: 275,
        })
        .expect("set duration");
    assert_eq!(snap_dur.frames[2].duration_ms, 275);

    // Delete id2 (index 1) and verify Undo -> Redo restores/reapplies accurately
    let snap_del = doc
        .update_timeline(TimelineAction::Delete { frame_id: id2 })
        .expect("delete id2");
    assert_eq!(snap_del.frames.len(), 4);

    let after_undo = doc.undo().expect("undo delete");
    assert_eq!(after_undo.frames.len(), 5);
    assert!(after_undo.can_redo);

    let after_redo = doc.redo().expect("redo delete");
    assert_eq!(after_redo.frames.len(), 4);
    assert_eq!(
        after_redo
            .frames
            .iter()
            .map(|f| f.id)
            .collect::<Vec<_>>(),
        vec![id1, dup_id, id0, inserted_id]
    );

    // --- Step 6: Encode & Save edited Animated WebP -> Re-open & verify end-to-end ---
    let final_output_path = tmp.path("final_edited.webp");
    let save_opts = EncodeOptions {
        lossless: true,
        quality: 95.0,
        method: 4,
        allow_mixed: false,
        loop_count: 7,
        exact: true,
    };

    let mut progress_events = Vec::new();
    let encoded_bytes = encode_animated_webp(
        &doc.frames,
        doc.canvas_width,
        doc.canvas_height,
        &save_opts,
        |p| progress_events.push(p),
    )
    .expect("encode final webp");

    assert_eq!(progress_events.len(), 5); // 4 encoding + 1 assembling
    assert_eq!(progress_events[0].phase, "encoding");
    assert_eq!(progress_events[4].phase, "assembling");

    std::fs::write(&final_output_path, &encoded_bytes).expect("write final webp");

    // Re-open the saved file with a fresh DocumentState and verify every frame & alpha channel
    let reopened_bytes = load_file_bytes(&final_output_path).expect("reload saved webp");
    let mut reopened = DocumentState::from_bytes(
        Some(final_output_path.to_string_lossy().into_owned()),
        reopened_bytes,
    )
    .expect("reopen DocumentState");

    let reopened_meta = reopened.document_meta();
    assert_eq!(reopened_meta.canvas_width, width);
    assert_eq!(reopened_meta.canvas_height, height);
    assert_eq!(reopened_meta.loop_count, 7);
    assert_eq!(reopened_meta.frames.len(), 4);
    assert_eq!(
        reopened_meta
            .frames
            .iter()
            .map(|f| f.duration_ms)
            .collect::<Vec<_>>(),
        vec![140, 275, 80, 310]
    );

    // Frame 0 in saved file is replaced id1 (transparent corner + center [255,64,32,192])
    let saved_f0 = reopened
        .get_frame_bytes(reopened_meta.frames[0].id, false)
        .expect("decode saved f0");
    assert_eq!(&saved_f0[0..4], &[0, 0, 0, 0]);
    assert_eq!(&saved_f0[center_off..center_off + 4], &[255, 64, 32, 192]);

    // Frame 2 in saved file is original id0 (Straight Alpha + RGB under alpha=0 preserved)
    let saved_f2 = reopened
        .get_frame_bytes(reopened_meta.frames[2].id, false)
        .expect("decode saved f2");
    assert_eq!(&saved_f2[0..4], &[200, 100, 50, 128]);
    assert_eq!(&saved_f2[4..8], &[240, 20, 10, 0]);

    // Frame 3 in saved file is the edited+inserted PNG frame (Straight Alpha preserved)
    let saved_f3 = reopened
        .get_frame_bytes(reopened_meta.frames[3].id, false)
        .expect("decode saved f3");
    assert_eq!(&saved_f3[0..4], &[200, 100, 50, 128]);
    assert_eq!(&saved_f3[8..12], &[50, 150, 250, 220]);
}

#[test]
fn e2e_background_erase_and_overwrite_save_preserves_transparency() {
    let tmp = TempDirGuard::new("webp_checker_bg_erase");
    let width = 8u32;
    let height = 8u32;

    // Create a 1-frame WebP with opaque background [250, 250, 250, 255] and subject in center [20, 80, 220, 255]
    let mut f0 = solid_rgba(width, height, [250, 250, 250, 255]);
    for y in 2..6 {
        for x in 2..6 {
            let off = (y * width as usize + x) * 4;
            f0[off..off + 4].copy_from_slice(&[20, 80, 220, 255]);
        }
    }

    let initial_frames = vec![FrameData {
        id: 1,
        rgba: Arc::new(f0),
        duration_ms: 100,
    }];
    let opts = EncodeOptions {
        lossless: true,
        quality: 90.0,
        method: 4,
        allow_mixed: false,
        loop_count: 0,
        exact: true,
    };

    let file_path = tmp.path("subject.webp");
    let raw = encode_animated_webp(&initial_frames, width, height, &opts, |_| {})
        .expect("encode initial single-frame webp");
    std::fs::write(&file_path, &raw).expect("write initial webp");

    let loaded = load_file_bytes(&file_path).expect("load webp");
    let mut doc = DocumentState::from_bytes(
        Some(file_path.to_string_lossy().into_owned()),
        loaded,
    )
    .expect("open doc");
    let frame_id = doc.document_meta().frames[0].id;

    // Simulate background erase: clear border pixels to (0, 0, 0, 0)
    let mut edited = doc.get_frame_bytes(frame_id, false).expect("decode f0");
    for y in 0..height as usize {
        for x in 0..width as usize {
            if x < 2 || x >= 6 || y < 2 || y >= 6 {
                let off = (y * width as usize + x) * 4;
                edited[off..off + 4].copy_from_slice(&[0, 0, 0, 0]);
            }
        }
    }

    let snap = doc.update_frame_rgba(frame_id, edited).expect("update frame rgba");
    assert!(snap.is_materialized);
    assert!(snap.can_undo);

    // Overwrite the same file path on disk (verify no Windows mmap lock)
    let out_bytes = encode_animated_webp(
        &doc.frames,
        doc.canvas_width,
        doc.canvas_height,
        &opts,
        |_| {},
    )
    .expect("re-encode edited webp");
    std::fs::write(&file_path, &out_bytes).expect("overwrite edited webp");

    let reloaded_bytes = load_file_bytes(&file_path).expect("reload overwritten webp");
    let mut reloaded = DocumentState::from_bytes(
        Some(file_path.to_string_lossy().into_owned()),
        reloaded_bytes,
    )
    .expect("reopen overwritten webp");

    let reloaded_meta = reloaded.document_meta();
    assert_eq!(reloaded_meta.frames.len(), 1);
    let px = reloaded
        .get_frame_bytes(reloaded_meta.frames[0].id, false)
        .expect("decode overwritten frame");

    // Border is transparent, subject remains opaque
    assert_eq!(&px[0..4], &[0, 0, 0, 0]);
    let center_off = (3 * width as usize + 3) * 4;
    assert_eq!(&px[center_off..center_off + 4], &[20, 80, 220, 255]);
}

#[test]
fn e2e_png_open_background_erase_save_png_and_save_as_webp() {
    let tmp = TempDirGuard::new("webp_checker_png_e2e");
    let width = 8u32;
    let height = 8u32;

    let mut rgba = solid_rgba(width, height, [245, 245, 245, 255]);
    for y in 2..6 {
        for x in 2..6 {
            let off = (y * width as usize + x) * 4;
            rgba[off..off + 4].copy_from_slice(&[30, 120, 240, 255]);
        }
    }

    let png_path = tmp.path("photo.png");
    export_rgba_to_png_file(&rgba, width, height, &png_path).expect("write fixture png");

    let loaded = load_file_bytes(&png_path).expect("load png bytes");
    let mut doc = DocumentState::from_bytes(
        Some(png_path.to_string_lossy().into_owned()),
        loaded,
    )
    .expect("open png document");
    let meta = doc.document_meta();
    assert_eq!(meta.source_format, SourceFormat::Png);
    assert_eq!(meta.frames.len(), 1);
    let fid = meta.frames[0].id;

    // Erase outer border background
    let mut edited = doc.get_frame_bytes(fid, false).expect("get png rgba");
    for y in 0..height as usize {
        for x in 0..width as usize {
            if x < 2 || x >= 6 || y < 2 || y >= 6 {
                let off = (y * width as usize + x) * 4;
                edited[off..off + 4].fill(0);
            }
        }
    }
    doc.update_frame_rgba(fid, edited).expect("update png pixels");

    // 1. Save back as PNG (overwrite) and reopen
    let saved_png_bytes = encode_rgba_to_png(
        &doc.get_frame_bytes(fid, false).unwrap(),
        width,
        height,
        false,
    )
    .expect("encode edited png");
    std::fs::write(&png_path, &saved_png_bytes).expect("overwrite png");

    let reopened_png_bytes = load_file_bytes(&png_path).expect("reload png");
    let mut reopened_png = DocumentState::from_bytes(
        Some(png_path.to_string_lossy().into_owned()),
        reopened_png_bytes,
    )
    .expect("reopen saved png");
    assert_eq!(reopened_png.source_format, SourceFormat::Png);
    let png_px = reopened_png
        .get_frame_bytes(reopened_png.document_meta().frames[0].id, false)
        .unwrap();
    assert_eq!(&png_px[0..4], &[0, 0, 0, 0]);
    let center_off = (3 * width as usize + 3) * 4;
    assert_eq!(&png_px[center_off..center_off + 4], &[30, 120, 240, 255]);

    // 2. Also Save As WebP from the edited PNG document and reopen
    let webp_path = tmp.path("photo_converted.webp");
    let webp_opts = EncodeOptions {
        lossless: true,
        quality: 90.0,
        method: 4,
        allow_mixed: false,
        loop_count: 0,
        exact: true,
    };
    let webp_bytes = encode_animated_webp(&doc.frames, width, height, &webp_opts, |_| {})
        .expect("encode png as webp");
    std::fs::write(&webp_path, &webp_bytes).expect("write converted webp");

    let reopened_webp_bytes = load_file_bytes(&webp_path).expect("reload converted webp");
    let mut reopened_webp = DocumentState::from_bytes(
        Some(webp_path.to_string_lossy().into_owned()),
        reopened_webp_bytes,
    )
    .expect("reopen converted webp");
    assert_eq!(reopened_webp.source_format, SourceFormat::WebP);
    let webp_px = reopened_webp
        .get_frame_bytes(reopened_webp.document_meta().frames[0].id, false)
        .unwrap();
    assert_eq!(&webp_px[0..4], &[0, 0, 0, 0]);
    assert_eq!(&webp_px[center_off..center_off + 4], &[30, 120, 240, 255]);
}
