# Kế hoạch Triển khai: WebP Animated Inspector & Editor

Tài liệu đặc tả kỹ thuật và lộ trình triển khai ứng dụng Desktop chuyên dụng để xem, phân tích thuộc tính (RIFF/ANMF), soi kênh Alpha/RGB, và chỉnh sửa (export/import frame, kéo thả sắp xếp, thêm/xóa, encode lưu lại) file Animated WebP.

---

## 1. Tech Stack & Dependencies

### Backend (Rust - Tauri v2)
- **Framework:** `tauri = "2"` + `tauri-plugin-dialog = "2"` (Open/Save file dialog gốc của OS) + `tauri-plugin-fs` (nếu cần).
- **WebP Core:** `libwebp-sys2` (FFI bindings trực tiếp tới `libwebp`, `libwebpdemux`, `libwebpmux` để decode `AnimDecoder`, `Demuxer` và encode `AnimEncoder`).
- **Xử lý ảnh phụ & Resize:** `image` (đọc/ghi PNG, JPG, BMP), `fast_image_resize` (tạo thumbnail và scale ảnh import bằng Lanczos3).
- **Hiệu năng & Bộ nhớ:** `memmap2` (đọc file lớn nhanh), `lru` (cache frame RGBA), `lz4_flex` (nén frame ít dùng khi RAM vượt ngưỡng), `tokio` (chạy encode bất đồng bộ trên `spawn_blocking`).
- **Serialization:** `serde`, `serde_json`.

### Frontend (TypeScript - React)
- **Core:** React 19, TypeScript, Vite, Tailwind CSS.
- **State Management:** `zustand`.
- **Drag & Drop Timeline:** `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`.
- **Icons:** `lucide-react`.
- **Rendering Engine:** Native **WebGL2** (không dùng Canvas 2D cho viewport chính).

---

## 2. Cấu trúc Thư mục Dự án

```text
webp-inspector/
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json             # Cấu hình window, drag-drop, file association (.webp)
│   └── src/
│       ├── main.rs
│       ├── lib.rs                  # Khởi tạo plugins, AppState, đăng ký invoke_handler
│       ├── state.rs                # AppState, DocumentState, FrameData, Undo/Redo stack
│       ├── commands.rs             # Toàn bộ Tauri IPC commands
│       └── webp/
│           ├── mod.rs
│           ├── riff_parser.rs      # Parse binary RIFF (VP8X, ANIM, ANMF, VP8/VP8L, EXIF/ICC)
│           ├── decoder.rs          # Wrapper WebPAnimDecoder (composited) & WebPDemuxer (raw patch)
│           ├── encoder.rs          # Wrapper WebPAnimEncoder (xuất Animated WebP + progress)
│           └── image_io.rs         # Export PNG, Import ảnh với FitMode, tạo Thumbnail
│
└── src/
    ├── main.tsx
    ├── App.tsx                     # Layout chính: Toolbar, Viewport, Inspector, Timeline
    ├── types/
    │   └── webp.ts                 # TypeScript interfaces khớp 100% với Rust serde structs
    ├── store/
    │   └── useEditorStore.ts       # Zustand store (document, playback, viewMode, selection)
    ├── bridge/
    │   └── ipc.ts                  # Typed wrappers gọi Tauri invoke & Channel
    ├── engine/
    │   ├── player.ts               # Vòng lặp rAF tính delta time theo duration_ms từng frame
    │   └── prefetcher.ts           # Lookahead buffer tải trước 2–4 frame kế tiếp
    ├── gl/
    │   ├── renderer.ts             # WebGL2 context, pan/zoom matrix, uniform updates, draw
    │   ├── texture.ts              # Cấp phát RGBA8 texture & cập nhật texSubImage2D
    │   └── shaders/
    │       ├── quad.vert.glsl      # Vertex shader hỗ trợ pan, zoom, aspect ratio
    │       └── inspect.frag.glsl   # Fragment shader: RGBA+Caro, RGB, Alpha, Alpha Heatmap
    └── components/
        ├── Toolbar.tsx             # Open, Save As, Undo/Redo, Play/Pause, Speed, View Modes
        ├── Viewport.tsx            # Canvas WebGL2 + chuột kéo/zoom + pixel RGBA eyedropper
        ├── Inspector.tsx           # Bảng thuộc tính RIFF, VP8X flags, thông số frame ANMF
        ├── Timeline.tsx            # Filmstrip kéo thả (@dnd-kit), thêm/xóa/thay thế frame, sửa ms
        └── ExportModal.tsx         # Hộp thoại chọn Lossless/Lossy, Quality, Method, Loop, Progress bar
```

---

## 3. Kiến trúc Dữ liệu & Quy tắc Kỹ thuật Cốt lõi

### 3.1. Mô hình Hybrid Document (Inspect vs. Edit)
- **Chế độ Inspect (Read-only khi vừa mở file):** Giữ file gốc + `WebPAnimDecoder` để đọc chính xác thông số RIFF, chunk `ANMF` gốc và xem `raw_patch` từng frame.
- **Chế độ Materialized Edit (kích hoạt ở thao tác sửa đầu tiên):** Giải mã toàn bộ frame thành **full-canvas Straight RGBA** độc lập để đảm bảo kéo thả, xóa, chèn frame không bị vỡ hình do phụ thuộc `blend`/`dispose`.
- **Cấu trúc Rust State (`state.rs`):**
  ```rust
  pub struct FrameData {
      pub id: u64,
      pub rgba: Arc<Vec<u8>>, // Straight RGBA (4 bytes/pixel)
      pub duration_ms: u32,
  }

  pub struct DocumentState {
      pub file_path: Option<String>,
      pub canvas_width: u32,
      pub canvas_height: u32,
      pub loop_count: u16,
      pub riff_metadata: RiffMetadata,
      pub frames: Vec<FrameData>,
      pub undo_stack: Vec<Vec<FrameData>>, // Clone Arc pointer, tốn rất ít RAM
      pub redo_stack: Vec<Vec<FrameData>>,
  }
  ```

### 3.2. Quy tắc Bắt buộc về Kênh màu & Truyền dữ liệu
1. **Zero-JSON Binary IPC:** Không bao giờ trả mảng pixel bằng JSON. Toàn bộ dữ liệu ảnh (`get_frame`, `get_thumbnail`) phải trả về `tauri::ipc::Response` (raw bytes -> `ArrayBuffer` bên JS).
2. **Straight Alpha xuyên suốt:**
   - Rust decode dùng `MODE_RGBA` (không premultiply).
   - WebGL2 đặt `gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)`.
   - Giữ nguyên giá trị RGB tại các pixel có `alpha = 0` để soi lỗi viền (halo/fringing) ở chế độ **RGB Only**.
3. **WebGL2 Texture Update:** Cấp phát 1 lần khi mở file (`texImage2D(..., null)`), các frame sau chỉ cập nhật bằng `texSubImage2D` với `Uint8Array` bọc trực tiếp `ArrayBuffer`.
4. **Eyedropper (Soi màu pixel):** Lưu `Uint8Array` của frame đang hiển thị trên RAM phía JS. Tính ngược tọa độ chuột qua ma trận pan/zoom để đọc trực tiếp 4 byte `(R, G, B, A)` thay vì gọi `gl.readPixels`.

---

## 4. Đặc tả IPC Commands (Rust <-> Frontend)

| Command | Input | Output | Mô tả |
| :--- | :--- | :--- | :--- |
| `open_webp` | `path: String` | `JSON (DocumentMeta)` | Mở file, parse RIFF, trả metadata + danh sách `FrameMeta`. |
| `get_frame` | `frame_id: u64, raw_patch: bool` | `ipc::Response` (Raw RGBA) | Trả mảng byte pixel để nạp lên WebGL2 Viewport. |
| `get_thumbnail` | `frame_id: u64, max_px: u32` | `ipc::Response` (PNG bytes) | Trả ảnh thu nhỏ (vd: 96px) cho thanh Timeline. |
| `export_frame` | `frame_id: u64, path: String` | `Result<(), String>` | Xuất 1 frame ra file PNG (giữ nguyên Straight Alpha). |
| `replace_frame` | `frame_id: u64, img_path: String, fit_mode: FitMode` | `JSON (FrameMeta)` | Import ảnh ngoài thay thế frame cũ (giữ nguyên `duration_ms`). |
| `insert_frames` | `index: usize, img_paths: Vec<String>, duration_ms: u32, fit_mode: FitMode` | `JSON (Vec<FrameMeta>)` | Thêm 1 hoặc nhiều ảnh vào vị trí bất kỳ trên Timeline. |
| `update_timeline` | `action: Reorder \| Delete \| SetDuration` | `JSON (Vec<FrameMeta>)` | Đổi thứ tự, xóa frame, sửa thời lượng ms (tự đẩy Undo stack). |
| `undo` / `redo` | *(none)* | `JSON (Vec<FrameMeta>)` | Hoàn tác / Làm lại trạng thái Timeline. |
| `save_webp` | `path: String, options: EncodeOptions, on_progress: Channel<EncodeProgress>` | `Result<SaveStats, String>` | Encode toàn bộ timeline bằng `WebPAnimEncoder` trên background thread. |

*Ghi chú `FitMode` khi import ảnh lệch kích thước canvas:* `PadCenter` (mặc định, chèn viền trong suốt), `Contain`, `Cover`, `Stretch`.

---

## 5. Lộ trình Triển khai (Step-by-Step Milestones)

### Step 1: Khởi tạo Dự án & Cấu hình Tauri v2
- Khởi tạo project Tauri v2 + React + TypeScript + Vite + Tailwind CSS.
- Cài đặt các crate Rust trong `Cargo.toml`: `tauri`, `tauri-plugin-dialog`, `libwebp-sys2`, `image`, `fast_image_resize`, `lru`, `serde`, `serde_json`, `tokio`.
- Cài đặt các package npm: `zustand`, `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities`, `lucide-react`.
- Cấu hình `tauri.conf.json` hỗ trợ kéo thả file vào cửa sổ và quyền dialog.
- **Tiêu chí hoàn thành:** `cargo tauri dev` chạy lên cửa sổ trống không lỗi biên dịch C/C++ từ `libwebp-sys2`.

### Step 2: Rust RIFF Parser & WebP Decoder
- Viết `riff_parser.rs`: Đọc binary header RIFF, trích xuất `VP8X` (flags: Alpha, Animation, EXIF, ICC), `ANIM` (bg_color, loop_count), và danh sách `ANMF` (`x, y, w, h, duration_ms, blend, dispose`, nén Lossy/Lossless).
- Viết `decoder.rs`: Wrap `WebPAnimDecoder` (decode composited Straight RGBA) và `WebPDemuxer` (decode raw patch). Tích hợp `lru` cache theo `frame_id`.
- Viết `state.rs` và 2 command đầu tiên: `open_webp`, `get_frame` (trả về `tauri::ipc::Response`).
- **Tiêu chí hoàn thành:** Mở được file `.webp` animated, in ra đúng JSON metadata và nhận được `ArrayBuffer` đúng kích thước `width * height * 4` ở Frontend.

### Step 3: WebGL2 Viewport, Shaders & Inspector UI
- Viết `quad.vert.glsl` và `inspect.frag.glsl` hỗ trợ các chế độ hiển thị tức thì:
  - `0`: **RGBA** trên nền caro (checkerboard tính theo screen-space để không bị vỡ khi zoom).
  - `1`: **RGB Only** (bỏ kênh alpha, đặt `a = 1.0`).
  - `2`: **Alpha Grayscale** (`vec4(a, a, a, 1.0)`).
  - `3`: **Alpha Heatmap** (tô màu nổi bật các pixel bán trong suốt `0.0 < a < 1.0`).
- Viết `renderer.ts` và `texture.ts` hỗ trợ pan (kéo chuột), zoom (cuộn chuột, chuyển sang `gl.NEAREST` khi zoom > 100%).
- Xây dựng `Viewport.tsx` (kèm pixel RGBA eyedropper khi hover) và `Inspector.tsx` (hiển thị thuộc tính RIFF + thông số frame hiện tại).
- **Tiêu chí hoàn thành:** Hiển thị mượt frame WebP, chuyển đổi 4 chế độ soi màu/alpha tức thì, zoom sát pixel thấy rõ từng ô vuông và đọc đúng giá trị `(R, G, B, A)`.

### Step 4: Playback Engine & Filmstrip Timeline
- Viết `player.ts` dùng `requestAnimationFrame` cộng dồn delta time khớp `duration_ms` từng frame, hỗ trợ đổi tốc độ (`0.25x`, `0.5x`, `1x`, `2x`), step `-1` / `+1`, toggle loop.
- Viết `prefetcher.ts` tải trước 2–4 frame kế tiếp khi đang Play.
- Viết command `get_thumbnail` ở Rust (dùng `fast_image_resize` thu nhỏ chiều cao về `96px`, encode PNG nhanh).
- Xây dựng `Timeline.tsx` hiển thị danh sách thumbnail, highlight frame đang chọn, cho phép click để nhảy frame.
- **Tiêu chí hoàn thành:** Animation chạy mượt 60fps đúng tốc độ thực, kéo scrubber và bấm phím mũi tên trái/phải để xem từng frame không bị lag.

### Step 5: Tính năng Chỉnh sửa (Export, Import/Replace, Reorder, Delete, Undo/Redo)
- Viết hàm `materialize_if_needed()` trong `DocumentState` để chuyển sang mảng frame độc lập khi bắt đầu chỉnh sửa.
- Viết `image_io.rs` và các command: `export_frame`, `replace_frame`, `insert_frames`, `update_timeline`, `undo`, `redo`.
- Tích hợp `@dnd-kit/sortable` vào `Timeline.tsx` để kéo thả thay đổi thứ tự frame.
- Thêm UI nút bấm / context menu trên từng frame: *Export PNG*, *Replace Image*, *Insert Before/After*, *Duplicate*, *Delete*, và ô nhập trực tiếp `duration_ms`.
- **Tiêu chí hoàn thành:** Export được frame ra PNG chuẩn alpha, sửa file PNG đó bằng app ngoài rồi import thay thế lại frame cũ; kéo thả đổi thứ tự, xóa/thêm frame và Ctrl+Z/Ctrl+Y hoạt động chính xác.

### Step 6: Encode & Save Animated WebP
- Viết `encoder.rs` dùng `WebPAnimEncoderNew`, `WebPPictureImportRGBA`, `WebPAnimEncoderAdd`, `WebPAnimEncoderAssemble` trong `libwebp-sys2`.
- Viết command `save_webp` chạy trên `tokio::task::spawn_blocking`, phát tiến độ qua `tauri::ipc::Channel`.
- Xây dựng `ExportModal.tsx` cho phép tùy chọn: Lossless / Lossy, Quality (`0–100`), Method (`0–6`), Allow Mixed, Loop Count, kèm thanh progress bar và thống kê dung lượng file sau khi lưu.
- **Tiêu chí hoàn thành:** Lưu lại thành file `.webp` hoàn chỉnh sau khi chỉnh sửa, mở lại bằng chính ứng dụng hoặc trình duyệt thấy đúng thứ tự frame, đúng thời lượng và giữ nguyên kênh alpha.